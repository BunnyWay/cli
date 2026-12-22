/**
 * Importing a video library into Stream, over the ports: the source's API
 * through `Web`, Stream through `Api`.
 *
 * One engine for every source. A source is data (its label, tag, hosts,
 * how it authenticates: `SourceSpec`, from the overlay) plus a small
 * adapter (`sources.ts`, a file per source) that lists its videos and
 * finds one's download URL. Stream's side is `stream.ts`, saved
 * credentials `connections.ts`, `stream import preview` `preview.ts`. A run
 * lists the source, reads which videos the library already holds (by the
 * source's tag on each), makes a collection per folder, and has Stream
 * fetch each new video by URL, then tags it. Nothing is kept on this
 * machine: the tags are the record, so a second run picks up where one
 * stopped, and a repeated one hands over nothing.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Duration, Effect } from "effect";
import type { StreamImportStartInput, StreamImportStatusInput } from "../../generated/inputs.ts";
import { Incomplete, isNotFound } from "../../kernel/errors.ts";
import type { VideoLibraryId } from "../../kernel/ids.ts";
import { Approval, formatRef, Planning, Progress } from "../../kernel/ports/index.ts";
import { waitFor } from "../../kernel/wait.ts";
import { clean, FetchAnswer, StreamCollectionWire } from "../mapping.ts";
import {
  allowedUrl,
  type Download,
  type ImportRun,
  type ImportStatus,
  type LibraryVideo,
  paceNotes,
  pacing,
  planImport,
  resumeCommand,
  type SourceSpec,
  type SourceVideo,
  videosOf,
  withoutSignatures,
} from "../model.ts";
import { connected, settingsOf } from "./connections.ts";
import { isTooFast, makePacer } from "./pacer.ts";
import { specOf } from "./sources.ts";
import { collections, fromSource, imported, libraryVideos, listedVideos, rateLimited, tag, videoId } from "./stream.ts";

interface Failure {
  readonly source: string;
  readonly title: string;
  readonly error: string;
}

const messageOf = (error: unknown) =>
  withoutSignatures(typeof error === "string" ? error : error instanceof Error ? error.message : String(error));

/** `stream import start`. */
export const startImport = (
  sources: Readonly<Record<string, SourceSpec>>,
  library: VideoLibraryId,
  input: StreamImportStartInput,
) =>
  Effect.gen(function* () {
    const { ref, spec, adapter } = yield* connected(sources, input.connection, settingsOf(input));
    const plan = yield* Planning;
    const progress = yield* Progress;
    const note = (message: string) => progress.report({ _tag: "Noted", message: clean(message, 1000) });
    yield* note(`Reading what ${spec.label} and the library hold...`);
    const [details, listing, held] = yield* Effect.all(
      [
        read("stream.libraries.get", { params: { id: library } }),
        adapter.list(input.folder),
        imported(library, spec.tag),
      ],
      { concurrency: 3 },
    );
    const name = details.Name ?? String(library);
    // Each video by the value its tag would hold, so the library's tags find it.
    const tagged = yield* Effect.forEach(listing.videos, (video) =>
      Effect.map(adapter.tagValue(video.id), (value) => ({ video, value })),
    );
    const byValue = new Map(tagged.map(({ video, value }) => [video.id, value]));
    const decided = planImport(
      tagged.map(({ video, value }) => ({ ...video, id: value, title: video.title })),
      held,
      input,
    );
    // Back to the source's ids: the plan ran on tag values.
    const sourceOf = new Map(tagged.map(({ video, value }) => [value, video]));
    const original = (video: SourceVideo) => sourceOf.get(video.id) ?? video;
    const batch = decided.toImport.slice(0, input.limit ?? decided.toImport.length);
    // Sized on the whole import, so the rest of a large one that stopped goes as gently.
    const size = decided.toImport.length + decided.imported.length + decided.encoding.length;
    const pace = pacing(spec, size, input);
    for (const message of paceNotes(spec, size, batch.length, input)) yield* note(message);

    const report = (queued: ImportRun["queued"], left: number): ImportRun => ({
      library: { id: library, name: details.Name ?? "" },
      source: ref.source,
      connection: formatRef(ref),
      ...(input.folder ? { folder: input.folder } : {}),
      found: listing.videos.length,
      alreadyImported: decided.imported.length,
      encoding: decided.encoding.length,
      stalled: decided.encoding.filter(({ copy }) => copy.stalled).length,
      queued,
      failedOnStream: decided.failed.map(({ video, copies }) => ({
        source: original(video).id,
        title: video.title,
        reason: copies.find((copy) => copy.permanent)?.reason ?? "",
        copies: copies.map((copy) => copy.guid),
      })),
      unsupported: decided.unsupported.map(({ video, reason }) => ({
        source: original(video).id,
        title: video.title,
        reason,
      })),
      remaining: left,
      pacing: pace,
    });

    const replaced = batch.reduce((sum, { replaces }) => sum + replaces.length, 0);
    if (batch.length > 0 && !plan) {
      const deleting = replaced > 0 ? `, deleting ${videosOf(replaced)} that failed or stalled there first` : "";
      const question = clean(`Import ${videosOf(batch.length)} into ${name}${deleting}?`, 1000);
      if (!(yield* (yield* Approval).ask(question))) return report([], decided.toImport.length);
    }

    // A collection per folder the batch has, found by name or made.
    const folderNames = new Map(listing.folders.map((folder) => [folder.id, folder.name]));
    const wanted = [
      ...new Set(batch.flatMap(({ video }) => (video.folder ? [folderNames.get(video.folder) ?? video.folder] : []))),
    ];
    const existing = wanted.length === 0 ? [] : yield* collections(library);
    const collectionByName = new Map(
      existing.flatMap((each) => (each.guid && each.name ? [[each.name.toLowerCase(), each.guid] as const] : [])),
    );
    for (const name of wanted) {
      if (collectionByName.has(name.toLowerCase())) continue;
      const made = yield* rateLimited(
        read("stream.collections.create", { params: { libraryId: library }, body: { name } }, StreamCollectionWire),
      );
      collectionByName.set(name.toLowerCase(), made.guid ?? `<new collection ${name}>`);
    }

    const queued: Array<ImportRun["queued"][number]> = [];
    const failed: Failure[] = [];
    const pacer = yield* makePacer(pace.delay);
    let tooFast = false;
    const what = `Importing from ${spec.label}`;

    yield* Effect.forEach(
      batch,
      ({ video: planned, replaces }) =>
        Effect.gen(function* () {
          const video = original(planned);
          const value = byValue.get(video.id) ?? video.id;
          const collectionName = video.folder ? (folderNames.get(video.folder) ?? video.folder) : undefined;
          const collection = collectionName ? collectionByName.get(collectionName.toLowerCase()) : undefined;
          // A dry run doesn't ask the source for a URL: some make one on request.
          const download: Download | undefined = plan
            ? { url: `https://${ref.source}.example/${encodeURIComponent(video.id)}`, title: video.title }
            : yield* adapter.download(video);
          if (!download) {
            return yield* Effect.fail(`${spec.label} doesn't have it any more, or has no file of it to download`);
          }
          if (!plan && !allowedUrl(spec, download)) {
            return yield* Effect.fail(`${spec.label} gave a download URL on a host it doesn't use`);
          }
          // Copies that failed or stalled, deleted first with --clean-failed or --retry-stalled.
          for (const guid of replaces) {
            yield* rateLimited(
              run("stream.videos.delete", { params: { libraryId: library, videoId: yield* videoId(guid) } }),
            ).pipe(Effect.catchIf(isNotFound, () => Effect.void));
          }
          const title = clean(download.title || video.title, 1000);
          // Last thing before Stream is asked, so the gap is between two of its fetches.
          const turn = plan ? 0 : yield* pacer.turn;
          const handOver = Effect.gen(function* () {
            const answer = yield* read(
              "stream.videos.fetch",
              {
                params: { libraryId: library, ...(collection ? { collectionId: collection } : {}) },
                body: { url: download.url, title, ...(download.headers ? { headers: download.headers } : {}) },
              },
              FetchAnswer,
            );
            if (answer.success === false) return yield* Effect.fail(answer.message ?? "Stream refused to fetch it");
            const { id } = answer;
            if (!id) return plan ? undefined : yield* Effect.fail("Stream didn't say which video it made");
            yield* tag(library, id, spec.tag, value, download).pipe(
              Effect.mapError(
                (error) =>
                  `Stream has it as ${id}, but tagging it failed, so another run would import it again: ${messageOf(error)}`,
              ),
            );
            return id;
          });
          // Never stopped between the two: an untagged video would be imported twice.
          const id = yield* rateLimited(Effect.uninterruptible(tagErrors(handOver))).pipe(
            Effect.tapError((error) =>
              Effect.gen(function* () {
                if (!isTooFast(error)) return;
                tooFast = true;
                const gap = yield* pacer.tooFast(turn);
                if (gap) yield* note(`Videos are failing to import: slowing down to one every ${gap}s`);
              }),
            ),
            Effect.mapError((error) =>
              isTooFast(error)
                ? new CommandInputError({
                    message: "Stream couldn't fetch it: import more slowly, with --delay or --concurrency",
                  })
                : error,
            ),
          );
          const faster = pacer.worked();
          if (faster) {
            yield* note(
              faster.base
                ? "Videos are importing again: back to full speed"
                : `Videos are importing again: speeding up to one every ${faster.seconds}s`,
            );
          }
          queued.push({
            source: video.id,
            title,
            ...(id ? { video: id } : {}),
            ...(collectionName ? { collection: collectionName } : {}),
          });
          yield* progress.report({ _tag: "Advanced", what, done: queued.length, total: batch.length, unit: "items" });
        }).pipe(
          Effect.catch((error: unknown) => {
            const { id, title } = original(planned);
            const reason = messageOf(error);
            failed.push({ source: id, title, error: reason });
            return note(`Couldn't import ${title} (${id}): ${reason}`);
          }),
        ),
      { concurrency: pace.concurrency, discard: true },
    );

    const problems: string[] = [];
    const handedOver = failed.length === 0;
    if (failed.length > 0) problems.push(`${failed.length} of ${videosOf(batch.length)} failed to import`);
    if (input.wait && !plan) {
      const waited = yield* encoded(library, spec, input, queued, decided.encoding, byValue);
      failed.push(...waited.failed.map((each) => ({ ...each, source: sourceOf.get(each.source)?.id ?? each.source })));
      if (waited.failed.length > 0) problems.push(`Stream couldn't encode ${videosOf(waited.failed.length)}`);
      if (waited.unfinished > 0) problems.push(`Stream was still encoding ${videosOf(waited.unfinished)}`);
    }

    const handed = queued.flatMap((each) => (each.video ? [each.video] : []));
    if (handed.length > 0 && !input.wait && !plan) {
      // A video takes some seconds to be listed: a run started before then would import it again.
      yield* waitFor({
        what: "the library to list them",
        poll: () => Effect.map(listedVideos(library), (videos) => new Set(videos.map((video) => video.guid))),
        until: (listed) => handed.every((guid) => listed.has(guid)),
        timeout: Duration.minutes(1),
      }).pipe(Effect.ignore);
    }

    const result = report(queued, decided.toImport.length - batch.length);
    if (problems.length > 0) {
      const again = resumeCommand(library, input, tooFast ? pacer.widest() : undefined);
      return yield* new Incomplete({
        step: `importing from ${spec.label}`,
        reason: problems.join("; "),
        completed: { failed, ...result },
        advice:
          handedOver && failed.length > 0
            ? `Check those files at the source, then import them again with: ${again} --clean-failed`
            : tooFast
              ? `Those handed over are skipped next time. Wait a while, then go on more slowly: ${again}`
              : `Those handed over are skipped next time. Go on with: ${again}`,
      });
    }
    return result;
  });

/** A failure of a use case's own, as an error with a tag, so the rate limit's retry can tell it from Stream's. */
const tagErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, (error) =>
    typeof error === "string" ? new CommandInputError({ message: error }) : (error as Exclude<E, string>),
  );

/**
 * With `--wait`: until Stream has encoded what this run handed over, and
 * what it was encoding already (not what stalled). Says how each ended in
 * `queued`; running out of time isn't a failure, so what's done isn't lost.
 */
const encoded = (
  library: VideoLibraryId,
  spec: SourceSpec,
  input: StreamImportStartInput,
  queued: Array<ImportRun["queued"][number]>,
  underway: ReturnType<typeof planImport>["encoding"],
  values: ReadonlyMap<string, string>,
) =>
  Effect.gen(function* () {
    // Each with the tag it carries, which the list may not show yet.
    const ids = new Map([
      ...queued.flatMap((each) => (each.video ? [[each.video, values.get(each.source) ?? each.source] as const] : [])),
      ...underway.flatMap(({ copy }) => (copy.stalled ? [] : [[copy.guid, copy.source] as const])),
    ]);
    const seen = new Set<string>();
    let last: ReadonlyArray<LibraryVideo> = [];
    // One not listed yet is still to come; one that was and isn't now has been deleted.
    const encoding = () =>
      last.filter((each) => each.status === "encoding").length + [...ids.keys()].filter((id) => !seen.has(id)).length;
    if (ids.size > 0) {
      yield* waitFor({
        what: `Stream to encode ${videosOf(ids.size)}`,
        poll: () =>
          Effect.gen(function* () {
            const listed = (yield* listedVideos(library)).flatMap((video) => {
              const value = ids.get(video.guid);
              return value === undefined ? [] : [{ ...video, metaTags: [{ property: spec.tag, value }] }];
            });
            for (const { guid } of listed) seen.add(guid);
            last = yield* fromSource(listed, spec.tag);
          }),
        until: () => encoding() === 0,
        describe: () => `${encoding()} still encoding`,
        timeout: Duration.minutes(input.waitTimeout),
        interval: Duration.seconds(10),
        maxInterval: Duration.minutes(1),
      }).pipe(Effect.catchTag("WaitTimedOut", () => Effect.void));
    }
    const final = new Map(last.map((each) => [each.guid, each.status]));
    for (const [index, each] of queued.entries()) {
      const status = each.video ? final.get(each.video) : undefined;
      if (status) queued[index] = { ...each, encoded: status };
    }
    return {
      unfinished: encoding(),
      failed: last.flatMap(
        (each): ReadonlyArray<Failure> =>
          each.status === "failed" ? [{ source: each.source, title: each.title, error: each.reason ?? "" }] : [],
      ),
    };
  });

/** `stream import status`: what the library holds from a source, by the tag on each video. */
export const importStatus = (
  sources: Readonly<Record<string, SourceSpec>>,
  library: VideoLibraryId,
  input: StreamImportStatusInput,
) =>
  Effect.gen(function* () {
    const [details, videos] = yield* Effect.all(
      [read("stream.libraries.get", { params: { id: library } }), libraryVideos(library)],
      { concurrency: 2 },
    );
    const tags = new Set(videos.flatMap((video) => (video.metaTags ?? []).map((each) => each.property)));
    const present = Object.keys(sources).filter((id) => tags.has(sources[id]?.tag));
    const source = input.source ?? (present.length === 1 ? present[0] : undefined);
    if (source === undefined) {
      return yield* new CommandInputError(
        present.length === 0
          ? { message: `Nothing in ${details.Name ?? library} was imported from another platform` }
          : { message: `The library holds videos from ${present.join(", ")}: pass one with --source` },
      );
    }
    const spec = yield* specOf(sources, source);
    const held = yield* fromSource(videos, spec.tag);
    const row = (video: LibraryVideo) => ({ video: video.guid, title: video.title, source: video.source });
    const encoding = held.filter((video) => video.status === "encoding");
    const failed = held.filter((video) => video.status === "failed");
    return {
      library: { id: library, name: details.Name ?? "" },
      source,
      total: held.length,
      playable: held.filter((video) => video.status === "playable").length,
      encoding: encoding.map((video) => ({
        ...row(video),
        progress: video.progress ?? 0,
        bytes: video.size ?? 0,
        stalled: video.stalled ?? false,
        ...(video.uploaded ? { queuedAt: video.uploaded } : {}),
      })),
      stalled: encoding.filter((video) => video.stalled).length,
      failed: failed.map((video) => ({ ...row(video), reason: video.reason ?? "" })),
      exitCode: failed.length > 0 ? 1 : 0,
    } satisfies ImportStatus;
  });

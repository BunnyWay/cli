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
import { read, run } from "@bunny.net/catalogue";
import { Duration, Effect, Option, Semaphore } from "effect";
import type { StreamImportStartInput, StreamImportStatusInput } from "../../generated/inputs.ts";
import { Incomplete } from "../../kernel/errors.ts";
import type { VideoLibraryId } from "../../kernel/ids.ts";
import { formatRef, Planning, Progress } from "../../kernel/ports/index.ts";
import { waitFor } from "../../kernel/wait.ts";
import { FetchAnswer, StreamCollectionWire } from "../mapping.ts";
import {
  allowedUrl,
  type Download,
  type ImportRun,
  type ImportStatus,
  type LibraryVideo,
  pacing,
  planImport,
  type SourceSpec,
  type SourceVideo,
} from "../model.ts";
import { connected, settingsOf } from "./connections.ts";
import { specOf } from "./sources.ts";
import { collections, imported, rateLimited, tag, videoId } from "./stream.ts";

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
    const [details, listing, held] = yield* Effect.all(
      [
        read("stream.libraries.get", { params: { id: library } }),
        adapter.list(input.folder),
        imported(library, spec.tag),
      ],
      { concurrency: 3 },
    );
    // Each video by the value its tag would hold, so the library's tags find it.
    const tagged = yield* Effect.forEach(listing.videos, (video) =>
      Effect.map(adapter.tagValue(video.id), (value) => ({ video, value })),
    );
    const byValue = new Map(tagged.map(({ video, value }) => [video.id, value]));
    const decided = planImport(
      tagged.map(({ video, value }) => ({ ...video, id: value, title: video.title })),
      held,
      input.cleanFailed,
    );
    // Back to the source's ids: the plan ran on tag values.
    const sourceOf = new Map(tagged.map(({ video, value }) => [value, video]));
    const original = (video: SourceVideo) => sourceOf.get(video.id) ?? video;
    const batch = decided.toImport.slice(0, input.limit ?? decided.toImport.length);
    const pace = pacing(spec, decided.toImport.length, input);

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
    const failed: Array<{ readonly source: string; readonly title: string; readonly error: string }> = [];
    const gate = yield* Semaphore.make(1);
    let started = 0;
    const what = `Importing from ${spec.label}`;

    yield* Effect.forEach(
      batch,
      ({ video: planned, replaces }) =>
        Effect.gen(function* () {
          yield* gate.withPermits(1)(
            Effect.suspend(() =>
              started++ === 0 || pace.delay === 0 ? Effect.void : Effect.sleep(Duration.seconds(pace.delay)),
            ),
          );
          const video = original(planned);
          const value = byValue.get(video.id) ?? video.id;
          const collectionName = video.folder ? (folderNames.get(video.folder) ?? video.folder) : undefined;
          const collection = collectionName ? collectionByName.get(collectionName.toLowerCase()) : undefined;
          // Copies Stream failed on, deleted first with --clean-failed.
          for (const guid of replaces) {
            yield* rateLimited(
              run("stream.videos.delete", { params: { libraryId: library, videoId: yield* videoId(guid) } }),
            );
          }
          // A dry run doesn't ask the source for a URL: some make one on request.
          const download: Download | undefined = plan
            ? { url: `https://${ref.source}.example/${encodeURIComponent(video.id)}`, title: video.title }
            : yield* adapter.download(video);
          if (!download) {
            return yield* Effect.fail(`${spec.label} has no downloadable file for it (yet)`);
          }
          if (!plan && !allowedUrl(spec, download.url)) {
            return yield* Effect.fail(`${spec.label} gave a download URL on a host it doesn't use`);
          }
          const title = download.title || video.title;
          const answer = yield* rateLimited(
            read(
              "stream.videos.fetch",
              {
                params: { libraryId: library, ...(collection ? { collectionId: collection } : {}) },
                body: { url: download.url, title, ...(download.headers ? { headers: download.headers } : {}) },
              },
              FetchAnswer,
            ),
          );
          if (answer.success === false) return yield* Effect.fail(answer.message ?? "Stream refused to fetch it");
          if (answer.id) yield* tag(library, answer.id, spec.tag, value);
          queued.push({
            source: video.id,
            title,
            ...(answer.id ? { video: answer.id } : {}),
            ...(collectionName ? { collection: collectionName } : {}),
          });
          yield* progress.report({ _tag: "Advanced", what, done: queued.length, total: batch.length, unit: "items" });
        }).pipe(
          Effect.catch((error: unknown) =>
            Effect.sync(() => {
              const video = original(planned);
              failed.push({
                source: video.id,
                title: video.title,
                error: typeof error === "string" ? error : error instanceof Error ? error.message : String(error),
              });
            }),
          ),
        ),
      { concurrency: pace.concurrency, discard: true },
    );

    if (input.wait && !plan && queued.some((each) => each.video)) {
      const ids = new Set(queued.flatMap((each) => (each.video ? [each.video] : [])));
      const states = (videos: ReadonlyArray<LibraryVideo>) => videos.filter((each) => ids.has(each.guid));
      const done = yield* waitFor({
        what: `Stream to encode ${ids.size} imported ${ids.size === 1 ? "video" : "videos"}`,
        poll: () => imported(library, spec.tag),
        until: (videos) => states(videos).every((each) => each.status !== "encoding"),
        describe: (videos) => `${states(videos).filter((each) => each.status === "encoding").length} still encoding`,
        timeout: Duration.hours(6),
        interval: Duration.seconds(10),
        maxInterval: Duration.minutes(1),
      });
      const final = new Map(
        Option.getOrElse(done, () => [] as ReadonlyArray<LibraryVideo>).map((each) => [each.guid, each.status]),
      );
      for (const [index, each] of queued.entries()) {
        const status = each.video ? final.get(each.video) : undefined;
        if (status) queued[index] = { ...each, encoded: status };
      }
    }

    const result: ImportRun = {
      library: { id: library, name: details.Name ?? "" },
      source: ref.source,
      connection: formatRef(ref),
      ...(input.folder ? { folder: input.folder } : {}),
      found: listing.videos.length,
      alreadyImported: decided.imported.length,
      encoding: decided.encoding.length,
      queued,
      failedOnStream: decided.failed.map(({ video, copies }) => ({
        source: original(video).id,
        title: video.title,
        copies,
      })),
      unsupported: decided.unsupported.map(({ video, reason }) => ({
        source: original(video).id,
        title: video.title,
        reason,
      })),
      remaining: decided.toImport.length - batch.length,
      pacing: pace,
    };
    if (failed.length > 0) {
      return yield* new Incomplete({
        step: `importing from ${spec.label}`,
        reason: `${failed.length} of ${batch.length} ${batch.length === 1 ? "video" : "videos"} failed; run it again to retry them (those handed over are skipped)`,
        completed: { ...result, failed },
      });
    }
    return result;
  });

/** `stream import status`: what the library holds from a source, by the tag on each video. */
export const importStatus = (
  sources: Readonly<Record<string, SourceSpec>>,
  library: VideoLibraryId,
  input: StreamImportStatusInput,
) =>
  Effect.gen(function* () {
    const spec = yield* specOf(sources, input.source);
    const [details, held] = yield* Effect.all(
      [read("stream.libraries.get", { params: { id: library } }), imported(library, spec.tag)],
      { concurrency: 2 },
    );
    const row = (video: LibraryVideo) => ({ video: video.guid, title: video.title, source: video.source });
    return {
      library: { id: library, name: details.Name ?? "" },
      source: input.source,
      total: held.length,
      playable: held.filter((video) => video.status === "playable").length,
      encoding: held.filter((video) => video.status === "encoding").map(row),
      failed: held.filter((video) => video.status === "failed").map(row),
    } satisfies ImportStatus;
  });

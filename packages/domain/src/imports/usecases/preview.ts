/**
 * `stream import preview`: what a saved connection would import, for
 * planning one, without asking the source for a download URL.
 */
import { read, resolveName } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { StreamImportPreviewInput } from "../../generated/inputs.ts";
import { formatRef } from "../../kernel/ports/index.ts";
import { estimateTranscription } from "../../videos/index.ts";
import { beyondLimits, type ImportPreview, planImport, type SourceSpec, type SourceVideo } from "../model.ts";
import { connected, settingsOf } from "./connections.ts";
import { imported, libraryIdOf } from "./stream.ts";

type Amount = ImportPreview["total"];

/** Videos, and their size and length where the listing says. */
const amountOf = (videos: ReadonlyArray<SourceVideo>): Amount => {
  const sized = videos.filter((video) => video.size !== undefined);
  const timed = videos.filter((video) => video.duration !== undefined);
  return {
    videos: videos.length,
    ...(sized.length > 0
      ? { bytes: sized.reduce((sum, video) => sum + (video.size ?? 0), 0), sized: sized.length }
      : {}),
    ...(timed.length > 0
      ? { seconds: Math.round(timed.reduce((sum, video) => sum + (video.duration ?? 0), 0)), timed: timed.length }
      : {}),
  };
};

/**
 * `stream import preview`: what a saved connection would import, for
 * planning one (which folders, how many per run): videos per folder, their
 * size and length where the source's listing says, and with a library,
 * how many it holds already (by the tags an import leaves) and what
 * transcribing the rest would cost. Asks the source for no download URL,
 * and returns no credential or URL.
 */
export const previewImport = (sources: Readonly<Record<string, SourceSpec>>, input: StreamImportPreviewInput) =>
  Effect.gen(function* () {
    const { ref, spec, adapter } = yield* connected(sources, input.connection, settingsOf(input));
    const listing = yield* adapter.list(input.folder);
    const byFolder = new Map<string, SourceVideo[]>();
    for (const video of listing.videos) {
      if (video.folder) byFolder.set(video.folder, [...(byFolder.get(video.folder) ?? []), video]);
    }
    const names = new Map(listing.folders.map((folder) => [folder.id, folder.name]));
    const folders = [...new Set([...names.keys(), ...byFolder.keys()])].map((id) => ({
      id,
      name: names.get(id) ?? id,
      ...amountOf(byFolder.get(id) ?? []),
    }));
    const unfiled = listing.videos.filter((video) => !video.folder);
    const preview: Mutable<ImportPreview> = {
      source: ref.source,
      connection: formatRef(ref),
      ...(input.folder ? { folder: input.folder } : {}),
      total: amountOf(listing.videos),
      folders,
      ...(spec.folders && unfiled.length > 0 ? { unfiled: amountOf(unfiled) } : {}),
      unsupported: listing.videos.filter((video) => beyondLimits(video) !== undefined).length,
      ...(input.videos
        ? {
            videos: listing.videos.map(({ id, title, folder, duration, size }) => ({
              id,
              title,
              ...(folder ? { folder: names.get(folder) ?? folder } : {}),
              ...(duration !== undefined ? { seconds: duration } : {}),
              ...(size !== undefined ? { bytes: size } : {}),
            })),
          }
        : {}),
    };
    if (input.library === undefined) return preview as ImportPreview;

    const library = yield* libraryIdOf(yield* resolveName("VideoLibraryId", input.library));
    const [details, held] = yield* Effect.all(
      [read("stream.libraries.get", { params: { id: library } }), imported(library, spec.tag)],
      { concurrency: 2 },
    );
    const tagged = yield* Effect.forEach(listing.videos, (video) =>
      Effect.map(adapter.tagValue(video.id), (value) => ({ ...video, id: value })),
    );
    const decided = planImport(tagged, held);
    const left = decided.toImport.map(({ video }) => video);
    preview.library = {
      id: library,
      name: details.Name ?? "",
      alreadyImported: decided.imported.length,
      encoding: decided.encoding.length,
      stalled: decided.encoding.filter(({ copy }) => copy.stalled).length,
      failedOnStream: decided.failed.length,
      toImport: amountOf(left),
    };
    if (details.EnableTranscribing === true && left.length > 0) {
      const languages = [...(details.TranscribingCaptionLanguages ?? [])];
      const timed = left.filter((video) => video.duration !== undefined);
      // Billed per video, each rounded up to a whole minute.
      const minutes = timed.reduce((sum, video) => sum + Math.ceil((video.duration ?? 0) / 60), 0);
      const estimate = estimateTranscription(minutes * 60, languages, undefined);
      const cost = estimate.cost ?? { min: 0, max: 0 };
      const dollars = (amount: number) => `$${amount.toFixed(2)}`;
      const amount = cost.min === cost.max ? dollars(cost.min) : `${dollars(cost.min)}-${dollars(cost.max)}`;
      const untimed = left.length - timed.length;
      preview.transcription = {
        languages: estimate.languages,
        minutes,
        untimed,
        cost,
        summary: `The library transcribes new videos itself: about ${amount} for ${minutes} min across ${timed.length} ${timed.length === 1 ? "video" : "videos"} ($0.10 per language-minute)${untimed > 0 ? `, plus ${untimed} whose length ${spec.label} doesn't say` : ""}.`,
      };
    }
    return preview as ImportPreview;
  });

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

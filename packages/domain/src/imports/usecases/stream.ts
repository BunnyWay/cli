/**
 * The Stream side of an import, through `Api`: a library's videos and
 * collections, read in pages under Stream's rate limit, and the tag that
 * records where each imported video came from.
 */
import { type Api, type ApiError, type ApiRejected, CommandInputError, read, run } from "@bunny.net/catalogue";
import { Clock, Duration, Effect, Option, Schedule, type Schema } from "effect";
import { isNotFound } from "../../kernel/errors.ts";
import { idFrom, VideoId, VideoLibraryId } from "../../kernel/ids.ts";
import { isSettled, libraryVideo, StreamCollectionWire, StreamPage, StreamVideoWire, withTag } from "../mapping.ts";
import type { Download, LibraryVideo } from "../model.ts";

/** The listing endpoints' documented ceiling, so a large library takes few requests. */
const STREAM_PAGE = 1000;
/** Stream's own rate limit: a 429 waits (5 seconds, then twice as long each time) and tries again. */
export const rateLimited = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "ApiRejected" && (error as unknown as ApiRejected).status === 429,
      times: 5,
      schedule: Schedule.exponential(Duration.seconds(5)),
    }),
  );

const allPages = <S extends Schema.Top>(
  page: (n: number) => Effect.Effect<
    {
      readonly items?: ReadonlyArray<S["Type"]> | null;
      readonly totalItems?: number | null;
      readonly itemsPerPage?: number | null;
    },
    ApiRejected | CommandInputError | ApiError,
    Api
  >,
) =>
  Effect.gen(function* () {
    const items: Array<S["Type"]> = [];
    for (let n = 1; ; n++) {
      const got = yield* page(n);
      const these = got.items ?? [];
      items.push(...these);
      // Stream may cap a page below what was asked: its own page size says whether this one was full.
      if (these.length < (got.itemsPerPage || STREAM_PAGE) || (got.totalItems ?? 0) <= items.length) break;
    }
    return items;
  });

/** A library's videos as its list has them, which runs behind: see `libraryVideos`. */
export const listedVideos = (library: VideoLibraryId) =>
  allPages<typeof StreamVideoWire>((page) =>
    rateLimited(
      read(
        "stream.videos.list",
        { params: { libraryId: library, page, itemsPerPage: STREAM_PAGE } },
        StreamPage(StreamVideoWire),
      ),
    ),
  );

/**
 * A library's videos. The list can miss a new video's tags until it's
 * encoded, so one that's unfinished and untagged is read on its own: taken as
 * it's listed, a second import would bring it in again.
 */
export const libraryVideos = (library: VideoLibraryId) =>
  Effect.flatMap(listedVideos(library), (videos) =>
    Effect.map(
      Effect.forEach(
        videos,
        (video) =>
          isSettled(video) || (video.metaTags ?? []).length > 0
            ? Effect.succeed([video])
            : Effect.flatMap(videoId(video.guid), (id) =>
                rateLimited(
                  read("stream.videos.get", { params: { libraryId: library, videoId: id } }, StreamVideoWire),
                ).pipe(
                  Effect.map((own) => [own]),
                  Effect.catchIf(isNotFound, () => Effect.succeed([])),
                ),
              ),
        { concurrency: 5 },
      ),
      (each) => each.flat(),
    ),
  );

export const collections = (library: VideoLibraryId) =>
  allPages<typeof StreamCollectionWire>((page) =>
    rateLimited(
      read(
        "stream.collections.list",
        { params: { libraryId: library, page, itemsPerPage: STREAM_PAGE } },
        StreamPage(StreamCollectionWire),
      ),
    ),
  );

export const videoId = (guid: string) =>
  Option.match(idFrom(VideoId, guid), {
    onNone: () => Effect.fail(new CommandInputError({ message: `"${guid}" isn't a video id` })),
    onSome: Effect.succeed,
  });

/** Those of a library's videos that were imported from the source, by the tag each carries. */
export const fromSource = (videos: ReadonlyArray<StreamVideoWire>, tag: string) =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    videos.flatMap((video): ReadonlyArray<LibraryVideo> => {
      const found = libraryVideo(tag, video, now);
      return found ? [found] : [];
    }),
  );

/** The library's videos imported from the source. */
export const imported = (library: VideoLibraryId, tag: string) =>
  Effect.flatMap(libraryVideos(library), (videos) => fromSource(videos, tag));

/** Tag a video with its id at the source and its description and keywords there, keeping its other tags (an update replaces the list). */
export const tag = (
  library: VideoLibraryId,
  guid: string,
  property: string,
  value: string,
  details: Pick<Download, "description" | "tags">,
) =>
  Effect.gen(function* () {
    const id = yield* videoId(guid);
    const video = yield* rateLimited(
      read("stream.videos.get", { params: { libraryId: library, videoId: id } }, StreamVideoWire),
    );
    yield* rateLimited(
      run("stream.videos.update", {
        params: { libraryId: library, videoId: id },
        body: { metaTags: withTag(video.metaTags ?? [], property, value, details) },
      }),
    );
  });

export const libraryIdOf = (raw: unknown) =>
  Option.match(idFrom(VideoLibraryId, raw), {
    onNone: () => Effect.fail(new CommandInputError({ message: `${String(raw)} isn't a video library id` })),
    onSome: Effect.succeed,
  });

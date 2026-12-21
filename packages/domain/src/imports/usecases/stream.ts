/**
 * The Stream side of an import, through `Api`: a library's videos and
 * collections, read in pages under Stream's rate limit, and the tag that
 * records where each imported video came from.
 */
import { type Api, type ApiError, type ApiRejected, CommandInputError, read, run } from "@bunny.net/catalogue";
import { Duration, Effect, Option, Schedule, type Schema } from "effect";
import { idFrom, VideoId, VideoLibraryId } from "../../kernel/ids.ts";
import { libraryVideo, StreamCollectionWire, StreamPage, StreamVideoWire, withTag } from "../mapping.ts";
import type { LibraryVideo } from "../model.ts";

/** The listing endpoints' documented ceiling, so a large library takes few requests. */
const STREAM_PAGE = 1000;
/** Stream's own rate limit: a 429 waits and tries again. */
export const rateLimited = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "ApiRejected" && (error as unknown as ApiRejected).status === 429,
      times: 5,
      schedule: Schedule.exponential(Duration.seconds(2)),
    }),
  );

const allPages = <S extends Schema.Top>(
  page: (
    n: number,
  ) => Effect.Effect<
    { readonly items?: ReadonlyArray<S["Type"]> | null; readonly totalItems?: number | null },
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
      if (these.length === 0 || these.length < STREAM_PAGE || (got.totalItems ?? 0) <= items.length) break;
    }
    return items;
  });

const libraryVideos = (library: VideoLibraryId) =>
  allPages<typeof StreamVideoWire>((page) =>
    rateLimited(
      read(
        "stream.videos.list",
        { params: { libraryId: library, page, itemsPerPage: STREAM_PAGE } },
        StreamPage(StreamVideoWire),
      ),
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

/** The library's videos imported from the source, by the tag each carries. */
export const imported = (library: VideoLibraryId, tag: string) =>
  Effect.map(libraryVideos(library), (videos) =>
    videos.flatMap((video): ReadonlyArray<LibraryVideo> => {
      const found = libraryVideo(tag, video);
      return found ? [found] : [];
    }),
  );

/** Tag a video with its id at the source, keeping its other tags (an update replaces the list). */
export const tag = (library: VideoLibraryId, guid: string, property: string, value: string) =>
  Effect.gen(function* () {
    const id = yield* videoId(guid);
    const video = yield* rateLimited(
      read("stream.videos.get", { params: { libraryId: library, videoId: id } }, StreamVideoWire),
    );
    yield* rateLimited(
      run("stream.videos.update", {
        params: { libraryId: library, videoId: id },
        body: { metaTags: withTag(video.metaTags ?? [], property, value) },
      }),
    );
  });

export const libraryIdOf = (raw: number) =>
  Option.match(idFrom(VideoLibraryId, raw), {
    onNone: () => Effect.fail(new CommandInputError({ message: `${raw} isn't a video library id` })),
    onSome: Effect.succeed,
  });

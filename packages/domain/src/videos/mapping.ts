/**
 * Stream's answers in, the videos object out: the only file that knows
 * their wire shapes. Stream has no generated client, so the parts read are
 * Schemas here; the catalogue checks each answer against them.
 */
import { Schema } from "effect";
import { directPlayUrl, type LibraryRef, type UploadedVideo, type VideoStatus, videoStatus } from "./model.ts";

const Optional = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

/** The parts of a video (`VideoModel`) read here. */
export const VideoWire = Schema.Struct({
  guid: Schema.String,
  title: Optional(Schema.String),
  status: Optional(Schema.Number),
  length: Optional(Schema.Number),
});
export type VideoWire = typeof VideoWire.Type;

/**
 * What `stream.videos.fetch` answers. The spec says a bare `StatusModel`,
 * but the API also sends the new video's `id` (a gap to report upstream).
 */
export const FetchAnswer = Schema.Struct({
  success: Optional(Schema.Boolean),
  message: Optional(Schema.String),
  id: Optional(Schema.String),
});

/** The parts of a library read here, from the generated core client's model. */
export interface LibraryWire {
  readonly Id?: number | null;
  readonly Name?: string | null;
  readonly ApiKey?: string | null;
  readonly EnableTranscribing?: boolean | null;
  readonly TranscribingCaptionLanguages?: ReadonlyArray<string> | null;
}

export const libraryRef = (id: LibraryRef["id"], library: LibraryWire): LibraryRef => ({
  id,
  name: library.Name ?? "",
});

export const statusOf = (video: Pick<VideoWire, "status">): VideoStatus => videoStatus(video.status ?? undefined);

export const uploaded = (
  library: LibraryRef,
  from: UploadedVideo["from"],
  title: string,
  video: Pick<VideoWire, "guid" | "title" | "status"> | undefined,
  size?: number,
): UploadedVideo => ({
  library,
  ...(video ? { id: video.guid } : {}),
  title: video?.title || title,
  from,
  ...(size !== undefined ? { size } : {}),
  status: video ? statusOf(video) : "planned",
  ...(video ? { play: directPlayUrl(library.id, video.guid) } : {}),
});

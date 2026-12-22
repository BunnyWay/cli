/**
 * Every source's answers in, the import object out: the only file that
 * knows their wire shapes, Stream's included. Each source's listing and
 * video become `SourceVideo`s and `SourceFolder`s; each one's downloadable
 * file becomes a `Download`, choosing the best rendition the way the
 * released CLI did.
 */
import { Effect, Schema } from "effect";
import {
  type Download,
  type LibraryVideo,
  type SourceFolder,
  type SourceVideo,
  STALLED_AFTER_MINUTES,
  withoutSignatures,
} from "./model.ts";

const Opt = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));
const Str = Opt(Schema.String);
const Num = Opt(Schema.Number);

/** Decode a source's answer with the parts read of it; a shape that doesn't fit is the source's drift. */
export const decodeAs =
  <S extends Schema.Top>(schema: S) =>
  (value: unknown) =>
    Schema.decodeUnknownEffect(schema as unknown as Schema.Decoder<S["Type"]>)(value).pipe(
      Effect.mapError((issue) => issue.message.split("\n")[0] ?? "an answer of an unexpected shape"),
    );

const byHeight = <A extends { readonly height?: number | null }>(a: A, b: A) => (b.height ?? 0) - (a.height ?? 0);
const byWidth = <A extends { readonly width?: number | null }>(a: A, b: A) => (b.width ?? 0) - (a.width ?? 0);

// Stream ---------------------------------------------------------------------

export const MetaTag = Schema.Struct({ property: Str, value: Str });
export type MetaTag = typeof MetaTag.Type;

export const StreamVideoWire = Schema.Struct({
  guid: Schema.String,
  title: Str,
  status: Num,
  metaTags: Opt(Schema.Array(MetaTag)),
  encodeProgress: Num,
  storageSize: Num,
  dateUploaded: Str,
  transcodingMessages: Opt(Schema.Array(Schema.Struct({ level: Num, issueCode: Num, message: Str }))),
});
export type StreamVideoWire = typeof StreamVideoWire.Type;

export const StreamPage = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ items: Opt(Schema.Array(item)), totalItems: Num, currentPage: Num, itemsPerPage: Num });

export const StreamCollectionWire = Schema.Struct({ guid: Str, name: Str });

export const FetchAnswer = Schema.Struct({ success: Opt(Schema.Boolean), message: Str, id: Str });

/** Transcoding messages at this level mean the video most likely won't play. */
const ERROR_LEVEL = 3;
/** Resolution, framerate, video or audio length, corrupted original: the same file fails again. */
const PERMANENT_ISSUES = [3, 4, 5, 6, 7];

/** Stream's dates are UTC, but come without a zone. */
const utc = (date: string) => (/(z|[+-]\d\d:?\d\d)$/i.test(date) ? date : `${date}Z`);

/** Stream is done with it: finished, failed, or a just-in-time library's playlists made. */
export const isSettled = ({ status }: StreamVideoWire) => [4, 5, 6, 8].includes(status ?? 0);

/** A library video imported from the source whose tag is `tag`, by its status. Others: none. */
export const libraryVideo = (tag: string, video: StreamVideoWire, now: number): LibraryVideo | undefined => {
  const source = video.metaTags?.find((each) => each.property === tag)?.value;
  if (!source) return undefined;
  const { status, dateUploaded } = video;
  const uploaded = dateUploaded ? utc(dateUploaded) : undefined;
  const held = {
    guid: video.guid,
    title: video.title ?? "",
    source,
    ...(uploaded ? { uploaded } : {}),
    ...(video.storageSize ? { size: video.storageSize } : {}),
  };
  // Finished, or a just-in-time library's playlists made.
  if (status === 4 || status === 8) return { ...held, status: "playable" };
  // Error, UploadFailed.
  if (status === 5 || status === 6) {
    const errors = (video.transcodingMessages ?? []).filter((each) => each.level === ERROR_LEVEL);
    const said = errors.flatMap((each) => (each.message ? [each.message] : []));
    const what = status === 6 ? "Stream couldn't fetch the file from the source" : "Stream couldn't encode it";
    return {
      ...held,
      status: "failed",
      reason: withoutSignatures([what, ...(said.length > 0 ? [said.join("; ")] : [])].join(": ")),
      permanent: errors.some((each) => PERMANENT_ISSUES.includes(each.issueCode ?? 0)),
    };
  }
  return {
    ...held,
    status: "encoding",
    progress: video.encodeProgress ?? 0,
    stalled:
      uploaded !== undefined && !video.storageSize && now - Date.parse(uploaded) > STALLED_AFTER_MINUTES * 60_000,
  };
};

/** Text from a source, without control characters, cut to `max`. */
export const clean = (text: string, max: number) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes and control characters is the point
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u001f\u007f-\u009f]/g, "")
    .slice(0, max);

/** The tags a video keeps, with the source's set and its description and keywords there (an update replaces the whole list). */
export const withTag = (
  existing: ReadonlyArray<MetaTag>,
  tag: string,
  value: string,
  { description, tags }: Pick<Download, "description" | "tags"> = {},
) => {
  const keywords = (tags ?? [])
    .slice(0, 50)
    .map((each) => clean(each, 100))
    .filter((each) => each !== "");
  const set: ReadonlyArray<MetaTag> = [
    ...(description ? [{ property: "description", value: clean(description, 10_000) }] : []),
    ...(keywords.length > 0 ? [{ property: "keywords", value: keywords.join(",") }] : []),
    { property: tag, value },
  ];
  return [...existing.filter((each) => !set.some(({ property }) => property === each.property)), ...set];
};

/** A source's description and tags, where it has them. */
const details = (
  description: string | null | undefined,
  tags: ReadonlyArray<string | null | undefined> | null = [],
) => {
  const named = (tags ?? []).flatMap((tag) => (tag ? [tag] : []));
  return { ...(description ? { description } : {}), ...(named.length > 0 ? { tags: named } : {}) };
};

// Vimeo ----------------------------------------------------------------------

export const VimeoPage = <S extends Schema.Top>(item: S) =>
  Schema.Struct({ data: Schema.Array(item), paging: Opt(Schema.Struct({ next: Str })) });

export const VimeoFolderWire = Schema.Struct({ uri: Schema.String, name: Str });

export const VimeoVideoWire = Schema.Struct({
  uri: Schema.String,
  name: Str,
  description: Str,
  tags: Opt(Schema.Array(Schema.Struct({ name: Str }))),
  duration: Num,
  width: Num,
  height: Num,
  download: Opt(Schema.Array(Schema.Struct({ quality: Str, link: Str, height: Num, size: Num }))),
  files: Opt(Schema.Array(Schema.Struct({ quality: Str, type: Str, link: Str, height: Num }))),
});
export type VimeoVideoWire = typeof VimeoVideoWire.Type;

/** `/users/1/projects/42` → `42`; `/videos/76979871` → `76979871`. */
export const lastSegment = (uri: string) => uri.split("/").filter(Boolean).at(-1) ?? uri;

export const vimeoFolder = (folder: typeof VimeoFolderWire.Type): SourceFolder => ({
  id: lastSegment(folder.uri),
  name: folder.name ?? lastSegment(folder.uri),
});

export const vimeoVideo = (video: VimeoVideoWire, folder: string | null): SourceVideo => {
  // The original's size, where the account may download it (what an import fetches).
  const size = video.download?.find((each) => each.quality === "source")?.size;
  return {
    id: lastSegment(video.uri),
    title: video.name ?? lastSegment(video.uri),
    folder,
    ...(video.duration ? { duration: video.duration } : {}),
    ...(video.width ? { width: video.width } : {}),
    ...(video.height ? { height: video.height } : {}),
    ...(size ? { size } : {}),
  };
};

/** The original file when the account may download it, else the tallest progressive MP4 (never HLS or DASH). */
export const vimeoDownload = (video: VimeoVideoWire): Download | undefined => {
  const downloads = (video.download ?? []).filter((each) => each.link);
  const original = downloads.find((each) => each.quality === "source") ?? [...downloads].sort(byHeight)[0];
  const progressive = (video.files ?? [])
    .filter(
      (file) =>
        file.type === "video/mp4" &&
        file.link &&
        file.quality !== "hls" &&
        file.quality !== "dash" &&
        !/\.(m3u8|mpd)(\?|$)/i.test(file.link),
    )
    .sort(byHeight)[0];
  const link = original?.link ?? progressive?.link;
  return link
    ? {
        url: link,
        title: video.name ?? "",
        ...details(
          video.description,
          video.tags?.map((tag) => tag.name),
        ),
      }
    : undefined;
};

// S3 -------------------------------------------------------------------------

/** XML text, unescaped. */
const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");

const tagText = (xml: string, tag: string) => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match?.[1] === undefined ? undefined : unescapeXml(match[1]);
};

/** A ListObjectsV2 page: each key with its size, and the token for the next page. */
export const s3Page = (xml: string) => ({
  keys: [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((match) => ({
    key: tagText(match[1] ?? "", "Key") ?? "",
    size: Number(tagText(match[1] ?? "", "Size") ?? 0),
  })),
  next: tagText(xml, "IsTruncated") === "true" ? tagText(xml, "NextContinuationToken") : undefined,
});

/** An S3 error document's code and message: `AccessDenied`, `NoSuchBucket`. */
export const s3Error = (xml: string) => ({ code: tagText(xml, "Code"), message: tagText(xml, "Message") });

/** Video files only: `.ts` segments only when asked, since an HLS bucket holds thousands of them. */
export const S3_VIDEO_EXTENSIONS = [
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".flv",
  ".wmv",
  ".m4v",
  ".mpg",
  ".mpeg",
  ".3gp",
  ".ogv",
  ".m2ts",
  ".mxf",
  ".vod",
  ".amv",
];

export const isS3Video = (key: string, includeTs: boolean) => {
  const lower = key.toLowerCase();
  return (
    !lower.endsWith("/") &&
    (S3_VIDEO_EXTENSIONS.some((extension) => lower.endsWith(extension)) || (includeTs && lower.endsWith(".ts")))
  );
};

/** `/videos/2024` → `videos/2024/`; empty for the bucket's root. */
export const s3Prefix = (text: string) => {
  const trimmed = text.replace(/^\/+/, "");
  return trimmed === "" || trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
};

/** A key's folder: its first path segment under the import's prefix, as the released CLI made collections. */
export const s3Folder = (key: string, prefix: string) => {
  const [folder, ...rest] = key.slice(prefix.length).split("/");
  return folder && rest.length > 0 ? folder : null;
};

/** From a `HEAD`: why an archived object can't be fetched yet, and the user metadata an import keeps. */
export const s3Object = (headers: Readonly<Record<string, string>>) => {
  const storage = headers["x-amz-storage-class"];
  const restore = headers["x-amz-restore"] ?? "";
  const tier = storage === "GLACIER" || storage === "DEEP_ARCHIVE" ? storage : headers["x-amz-archive-status"];
  const archived =
    !tier || restore.includes('ongoing-request="false"')
      ? undefined
      : restore.includes('ongoing-request="true"')
        ? `it's in ${tier} and its restore is still in progress`
        : `it's in ${tier}; restore it in S3 first`;
  return {
    archived,
    ...details(
      headers["x-amz-meta-description"],
      headers["x-amz-meta-tags"]?.split(",").map((tag) => tag.trim()),
    ),
  };
};

export const s3Video = (bucket: string, key: string, prefix: string, size?: number): SourceVideo => ({
  ...(size !== undefined ? { size } : {}),
  id: `${bucket}/${key}`,
  title:
    key
      .split("/")
      .at(-1)
      ?.replace(/(?<=.)\.[^.]+$/, "") ?? key,
  folder: s3Folder(key, prefix),
});

// Mux ------------------------------------------------------------------------

export const MuxAssetWire = Schema.Struct({
  id: Schema.String,
  status: Str,
  duration: Num,
  passthrough: Str,
  meta: Opt(Schema.Struct({ title: Str })),
  tracks: Opt(Schema.Array(Schema.Struct({ type: Str }))),
  master_access: Str,
  master: Opt(Schema.Struct({ status: Str, url: Str })),
  playback_ids: Opt(Schema.Array(Schema.Struct({ id: Str, policy: Str }))),
  static_renditions: Opt(
    Schema.Struct({ status: Str, files: Opt(Schema.Array(Schema.Struct({ name: Str, status: Str }))) }),
  ),
});
export type MuxAssetWire = typeof MuxAssetWire.Type;

export const MuxList = Schema.Struct({ data: Opt(Schema.Array(MuxAssetWire)), next_cursor: Str });
export const MuxOne = Schema.Struct({ data: MuxAssetWire });

const hasVideoTrack = (asset: MuxAssetWire) => !asset.tracks || asset.tracks.some((track) => track.type === "video");

/** A ready asset with a video track is something to import. */
export const muxImportable = (asset: MuxAssetWire) => asset.status === "ready" && hasVideoTrack(asset);

export const muxVideo = (asset: MuxAssetWire): SourceVideo => ({
  id: asset.id,
  title: asset.meta?.title || asset.passthrough || asset.id,
  folder: null,
  ...(asset.duration ? { duration: asset.duration } : {}),
});

/** Best first: the highest static rendition Mux has made. */
const MUX_RENDITIONS = [
  "highest.mp4",
  "capped-1080p.mp4",
  "2160p.mp4",
  "1440p.mp4",
  "1080p.mp4",
  "high.mp4",
  "720p.mp4",
  "medium.mp4",
  "540p.mp4",
  "480p.mp4",
  "360p.mp4",
  "low.mp4",
  "270p.mp4",
];

/** The master file while temporary master access is ready, else the best static MP4 of a public playback id. */
export const muxDownload = (asset: MuxAssetWire): Download | undefined => {
  if (!hasVideoTrack(asset)) return undefined;
  const title = asset.meta?.title || asset.passthrough || "";
  if (asset.master_access === "temporary" && asset.master?.status === "ready" && asset.master.url) {
    return { url: asset.master.url, title };
  }
  const playback = asset.playback_ids?.find((each) => each.policy === "public")?.id;
  if (!playback) return undefined;
  const ready = (asset.static_renditions?.files ?? []).filter((file) =>
    file.status ? file.status === "ready" : asset.static_renditions?.status === "ready",
  );
  const best = MUX_RENDITIONS.find((name) => ready.some((file) => file.name === name));
  return best ? { url: `https://stream.mux.com/${playback}/${best}`, title } : undefined;
};

// Wistia ---------------------------------------------------------------------

export const WistiaProjectWire = Schema.Struct({ id: Schema.Number, hashedId: Schema.String, name: Str });

export const WistiaMediaWire = Schema.Struct({
  hashed_id: Schema.String,
  name: Str,
  description: Str,
  type: Str,
  status: Str,
  duration: Num,
  assets: Opt(
    Schema.Array(Schema.Struct({ type: Str, url: Str, contentType: Str, width: Num, height: Num, fileSize: Num })),
  ),
});
export type WistiaMediaWire = typeof WistiaMediaWire.Type;

export const wistiaVideo = (media: WistiaMediaWire, folder: string | null): SourceVideo => {
  const original = media.assets?.find((asset) => asset.type === "OriginalFile");
  return {
    id: media.hashed_id,
    title: media.name ?? media.hashed_id,
    folder,
    ...(media.duration ? { duration: media.duration } : {}),
    ...(original?.width ? { width: original.width } : {}),
    ...(original?.height ? { height: original.height } : {}),
    ...(original?.fileSize ? { size: original.fileSize } : {}),
  };
};

const WISTIA_ASSETS = ["OriginalFile", "HdMp4VideoFile", "MdMp4VideoFile", "Mp4VideoFile", "IPhoneVideoFile"];

/** The original file, else the best MP4, on https. */
export const wistiaDownload = (media: WistiaMediaWire): Download | undefined => {
  const assets = media.assets ?? [];
  const asset =
    WISTIA_ASSETS.map((type) => assets.find((each) => each.type === type && each.url)).find(Boolean) ??
    assets.find((each) => each.url && each.contentType?.includes("video/mp4"));
  return asset?.url
    ? { url: asset.url.replace(/^http:\/\//, "https://"), title: media.name ?? "", ...details(media.description) }
    : undefined;
};

// Cloudflare Stream ----------------------------------------------------------

export const CloudflareVideoWire = Schema.Struct({
  uid: Schema.String,
  created: Str,
  readyToStream: Opt(Schema.Boolean),
  requireSignedURLs: Opt(Schema.Boolean),
  duration: Num,
  size: Num,
  meta: Opt(Schema.Struct({ name: Str, description: Str })),
  input: Opt(Schema.Struct({ width: Num, height: Num })),
});
export type CloudflareVideoWire = typeof CloudflareVideoWire.Type;

export const CloudflareList = Schema.Struct({ result: Opt(Schema.Array(CloudflareVideoWire)) });
export const CloudflareOne = Schema.Struct({ result: CloudflareVideoWire });
export const CloudflareDownloads = Schema.Struct({
  result: Opt(Schema.Struct({ default: Opt(Schema.Struct({ status: Str, url: Str, error: Str })) })),
});

export const cloudflareDetails = (video: CloudflareVideoWire) => ({
  title: video.meta?.name ?? "",
  ...details(video.meta?.description),
});

export const cloudflareVideo = (video: CloudflareVideoWire): SourceVideo => ({
  id: video.uid,
  title: video.meta?.name || video.uid,
  folder: null,
  ...(video.duration && video.duration > 0 ? { duration: video.duration } : {}),
  ...(video.size ? { size: video.size } : {}),
  ...(video.input?.width && video.input.width > 0 ? { width: video.input.width } : {}),
  ...(video.input?.height && video.input.height > 0 ? { height: video.input.height } : {}),
});

// JW Player ------------------------------------------------------------------

const JwSource = Schema.Struct({ file: Str, type: Str, width: Num });

export const JwMediaWire = Schema.Struct({
  id: Schema.String,
  status: Str,
  hosting_type: Str,
  sources: Opt(Schema.Array(JwSource)),
  metadata: Opt(Schema.Struct({ title: Str, description: Str, tags: Opt(Schema.Array(Schema.String)), duration: Num })),
});
export type JwMediaWire = typeof JwMediaWire.Type;

export const JwList = Schema.Struct({ media: Opt(Schema.Array(JwMediaWire)), total: Num });

export const JwDelivery = Schema.Struct({
  playlist: Opt(Schema.Array(Schema.Struct({ sources: Opt(Schema.Array(JwSource)) }))),
});

export const jwVideo = (media: JwMediaWire): SourceVideo => ({
  id: media.id,
  title: media.metadata?.title || media.id,
  folder: null,
  ...(media.metadata?.duration ? { duration: media.metadata.duration } : {}),
});

/** The widest MP4 the media lists (the management API sometimes leaves them out), else the delivery API does. */
export const jwDownload = (media: JwMediaWire, delivery?: typeof JwDelivery.Type): Download | undefined => {
  const best = ((delivery ? delivery.playlist?.[0]?.sources : media.sources) ?? [])
    .filter((source) => source.file && (source.type === "video/mp4" || source.file.endsWith(".mp4")))
    .sort(byWidth)[0];
  return best?.file
    ? {
        url: best.file,
        title: media.metadata?.title ?? "",
        ...details(media.metadata?.description, media.metadata?.tags),
        ...(media.hosting_type === "external" ? { external: true } : {}),
      }
    : undefined;
};

// Brightcove -----------------------------------------------------------------

export const BrightcoveToken = Schema.Struct({ access_token: Schema.String, expires_in: Num });
export const BrightcoveFolderWire = Schema.Struct({ id: Schema.String, name: Str });
export const BrightcoveVideoWire = Schema.Struct({
  id: Schema.String,
  name: Str,
  description: Str,
  tags: Opt(Schema.Array(Schema.String)),
  state: Str,
  duration: Num,
});
export type BrightcoveVideoWire = typeof BrightcoveVideoWire.Type;
export const BrightcoveSources = Schema.Array(Schema.Struct({ src: Str, container: Str, type: Str, width: Num }));

export const brightcoveVideo = (video: BrightcoveVideoWire, folder: string | null): SourceVideo => ({
  id: video.id,
  title: video.name ?? video.id,
  folder,
  // Brightcove counts milliseconds.
  ...(video.duration ? { duration: video.duration / 1000 } : {}),
});

/** The widest https MP4 rendition. */
export const brightcoveDownload = (
  video: BrightcoveVideoWire,
  sources: typeof BrightcoveSources.Type,
): Download | undefined => {
  const best = sources
    .filter(
      (source) => source.src?.startsWith("https://") && (source.container === "MP4" || source.type === "video/mp4"),
    )
    .sort(byWidth)[0];
  return best?.src ? { url: best.src, title: video.name ?? "", ...details(video.description, video.tags) } : undefined;
};

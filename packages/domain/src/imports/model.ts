/**
 * Moving a video library into Stream from another platform, as a person
 * means it: the videos at the source (in folders, where it has them),
 * which of them the library already holds, and what a run handed over.
 *
 * | Business object | Resources                                                                        |
 * | --------------- | -------------------------------------------------------------------------------- |
 * | ImportRun       | The source's listing (its API, through `Web`), the library's videos and          |
 * |                 | collections (`stream.videos.list`, `stream.collections.list`), a collection made |
 * |                 | per folder, and each video fetched by URL (`stream.videos.fetch`), then tagged   |
 * | ImportStatus    | The library's videos carrying the source's tag                                   |
 * | ImportSources   | The sources, from the IR (`args`)                                                |
 * | ImportPreview   | The source's listing, through a saved connection, and the library's tags         |
 * | ImportConnection| A connection saved on this machine (`Vault`): its name, never its values         |
 *
 * Every video an import hands over is tagged with its id at the source (a
 * metaTag named for the source, `vimeoId`), so the library itself records
 * what's imported: a second run skips those, which makes an interrupted run
 * resumable and a repeated one harmless, with nothing kept on this machine.
 */
import { Schema } from "effect";
import type {
  StreamImportConnectSource,
  StreamImportPreviewInput,
  StreamImportStartInput,
} from "../generated/inputs.ts";
import { VideoLibraryId } from "../kernel/ids.ts";

export type SourceId = StreamImportConnectSource;

/** How a source's API is authenticated, naming the input fields that hold the credentials. */
export const SourceAuth = Schema.Union([
  Schema.Struct({ scheme: Schema.Literal("bearer"), token: Schema.String }),
  Schema.Struct({ scheme: Schema.Literal("basic"), user: Schema.String, password: Schema.String }),
  Schema.Struct({ scheme: Schema.Literal("oauth-client-credentials"), user: Schema.String, password: Schema.String }),
  Schema.Struct({
    scheme: Schema.Literal("aws-sigv4"),
    key: Schema.String,
    secret: Schema.String,
    session: Schema.String,
  }),
]);
export type SourceAuth = typeof SourceAuth.Type;

/** A source as the overlay declares it (`SOURCES` in generator/overlay/stream.ts). */
export const SourceSpec = Schema.Struct({
  label: Schema.String,
  /** The metaTag a video imported from it carries, holding its id there. */
  tag: Schema.String,
  /** Its folders become collections. */
  folders: Schema.Boolean,
  /** Hosts a download URL from it may be on (or under). Empty: any https URL. */
  hosts: Schema.Array(Schema.String),
  auth: SourceAuth,
  /** Gentler pacing for an import of more than `over` videos, unless the flags say otherwise. */
  large: Schema.optionalKey(Schema.Struct({ over: Schema.Number, concurrency: Schema.Number, delay: Schema.Number })),
});
export type SourceSpec = typeof SourceSpec.Type;

export const SourceArgs = Schema.Struct({ sources: Schema.Record(Schema.String, SourceSpec) });

export const SourceFieldSpec = Schema.Struct({
  source: Schema.String,
  key: Schema.String,
  flag: Schema.String,
  env: Schema.Array(Schema.String),
  secret: Schema.Boolean,
  required: Schema.Boolean,
});
export const SourcesArgs = Schema.Struct({
  sources: Schema.Record(Schema.String, SourceSpec),
  fields: Schema.Array(SourceFieldSpec),
});

/** A folder at the source. */
export interface SourceFolder {
  readonly id: string;
  readonly name: string;
}

/** A video at the source, as its listing has it. */
export interface SourceVideo {
  /** Its id there, unique within the source (S3: `bucket/key`). */
  readonly id: string;
  readonly title: string;
  readonly folder: string | null;
  /** Seconds, when the listing says. */
  readonly duration?: number;
  readonly width?: number;
  readonly height?: number;
  /** Bytes of the file Stream would fetch, when the listing says. */
  readonly size?: number;
}

export interface SourceListing {
  readonly folders: ReadonlyArray<SourceFolder>;
  readonly videos: ReadonlyArray<SourceVideo>;
}

/** Where Stream fetches one video from, and what to call it. */
export interface Download {
  readonly url: string;
  /** Empty when the source has none: the listing's title is used. */
  readonly title: string;
  /** Headers Stream sends with the fetch (a source that wants them). */
  readonly headers?: Readonly<Record<string, string>>;
}

/** A video already in the library, by what its tag and status say. */
export interface LibraryVideo {
  readonly guid: string;
  readonly title: string;
  readonly status: "playable" | "encoding" | "failed";
  /** The source id its tag holds. */
  readonly source: string;
}

/** Stream refuses longer videos, and anything over 2160p. */
export const MAX_DURATION_SECONDS = 72 * 3600;
const MAX_LONG_EDGE = 3840;
const MAX_SHORT_EDGE = 2160;

/** Why Stream would refuse a video, if the listing shows it. */
export const beyondLimits = (video: SourceVideo): string | undefined => {
  if (video.duration !== undefined && video.duration > MAX_DURATION_SECONDS) {
    return `longer than Stream's ${MAX_DURATION_SECONDS / 3600} hours`;
  }
  if (video.width && video.height) {
    const long = Math.max(video.width, video.height);
    const short = Math.min(video.width, video.height);
    if (long > MAX_LONG_EDGE || short > MAX_SHORT_EDGE) return `${video.width}x${video.height} is over Stream's 2160p`;
  }
  return undefined;
};

/** Whether a download URL is one Stream may be sent to fetch: https, on one of the source's hosts. */
export const allowedUrl = (spec: SourceSpec, url: string) => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return spec.hosts.length === 0 || spec.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
};

export const DEFAULT_CONCURRENCY = 3;
export const DEFAULT_URL_TTL = 21_600;

/** How fast a run goes: the flags, else the source's gentler pace for a large import, else the defaults. */
export const pacing = (
  spec: SourceSpec,
  toImport: number,
  input: Pick<StreamImportStartInput, "concurrency" | "delay">,
): { readonly concurrency: number; readonly delay: number } => {
  const large = spec.large && toImport > spec.large.over ? spec.large : undefined;
  return {
    concurrency: input.concurrency ?? large?.concurrency ?? DEFAULT_CONCURRENCY,
    delay: input.delay ?? large?.delay ?? 0,
  };
};

/** Sources without folders: `--folder` means nothing to them. */
const FOLDERLESS: Readonly<Record<string, string>> = {
  mux: "Mux",
  cloudflare: "Cloudflare Stream",
  jwplayer: "JW Player",
};

/** The ranges clauses can't state, and a folder for a source without any: checked before anything is sent. */
export const importLimits = (
  input: Partial<StreamImportStartInput> | Partial<StreamImportPreviewInput>,
): string | undefined => {
  const run = input as Partial<StreamImportStartInput>;
  if (run.concurrency !== undefined && (run.concurrency < 1 || run.concurrency > 20)) {
    return "--concurrency must be between 1 and 20";
  }
  if (run.delay !== undefined && (run.delay < 0 || run.delay > 600)) return "--delay must be between 0 and 600";
  if (run.limit !== undefined && run.limit < 1) return "--limit must be at least 1";
  if (run.urlTtl !== undefined && (run.urlTtl < 3600 || run.urlTtl > 604_800)) {
    return "--url-ttl must be between 3600 and 604800 seconds";
  }
  const source = typeof input.connection === "string" ? input.connection.split(":")[0] : undefined;
  const label = source ? FOLDERLESS[source] : undefined;
  if (input.folder !== undefined && label) return `${label} has no folders: drop --folder`;
  return undefined;
};

/** A connection's values that a pattern can't check: an S3 endpoint is https. */
export const connectionLimits = (input: { readonly s3Endpoint?: string | undefined }): string | undefined =>
  input.s3Endpoint !== undefined && !/^https:\/\/[^/]+/.test(input.s3Endpoint)
    ? "--s3-endpoint must be an https:// URL"
    : undefined;

/**
 * What a run does with each video at the source, given what the library
 * holds: skip it (imported, or still encoding), import it, or leave it (a
 * copy Stream failed on, unless `cleanFailed` says to delete it and try
 * again; or one beyond Stream's limits).
 */
export const planImport = (
  videos: ReadonlyArray<SourceVideo>,
  library: ReadonlyArray<LibraryVideo>,
  cleanFailed: boolean,
) => {
  const bySource = new Map<string, LibraryVideo[]>();
  for (const video of library) bySource.set(video.source, [...(bySource.get(video.source) ?? []), video]);
  const imported: SourceVideo[] = [];
  const encoding: SourceVideo[] = [];
  const failed: Array<{ readonly video: SourceVideo; readonly copies: ReadonlyArray<string> }> = [];
  const unsupported: Array<{ readonly video: SourceVideo; readonly reason: string }> = [];
  const toImport: Array<{ readonly video: SourceVideo; readonly replaces: ReadonlyArray<string> }> = [];
  for (const video of videos) {
    const copies = bySource.get(video.id) ?? [];
    const reason = beyondLimits(video);
    if (copies.some((copy) => copy.status === "playable")) imported.push(video);
    else if (copies.some((copy) => copy.status === "encoding")) encoding.push(video);
    else if (reason) unsupported.push({ video, reason });
    else if (copies.length > 0 && !cleanFailed) failed.push({ video, copies: copies.map((copy) => copy.guid) });
    else toImport.push({ video, replaces: copies.map((copy) => copy.guid) });
  }

  return { imported, encoding, failed, unsupported, toImport };
};

const Library = Schema.Struct({ id: VideoLibraryId, name: Schema.String });

const Video = Schema.Struct({
  /** Its id at the source. */
  source: Schema.String,
  title: Schema.String,
});

export const ImportRun = Schema.Struct({
  library: Library,
  source: Schema.String,
  /** The connection it read the source with (`vimeo:work`). */
  connection: Schema.String,
  folder: Schema.optionalKey(Schema.String),
  /** Videos at the source (in the folder, if one was named). */
  found: Schema.Number,
  /** In the library and encoded already: skipped. */
  alreadyImported: Schema.Number,
  /** In the library and still encoding: skipped. */
  encoding: Schema.Number,
  /** Handed to Stream in this run: it fetches and encodes them in the background, unless `--wait`. */
  queued: Schema.Array(
    Schema.Struct({
      ...Video.fields,
      /** The new video's GUID. Absent in a dry run. */
      video: Schema.optionalKey(Schema.String),
      collection: Schema.optionalKey(Schema.String),
      /** With `--wait`: how its encode ended. */
      encoded: Schema.optionalKey(Schema.Literals(["playable", "failed", "encoding"])),
    }),
  ),
  /** Copies Stream failed on: imported again only with `--clean-failed`, which deletes them first. */
  failedOnStream: Schema.Array(Schema.Struct({ ...Video.fields, copies: Schema.Array(Schema.String) })),
  /** Beyond Stream's limits (length, resolution): not handed over. */
  unsupported: Schema.Array(Schema.Struct({ ...Video.fields, reason: Schema.String })),
  /** Left for another run by `--limit`. */
  remaining: Schema.Number,
  pacing: Schema.Struct({ concurrency: Schema.Number, delay: Schema.Number }),
});
export type ImportRun = typeof ImportRun.Type;

export const ImportStatus = Schema.Struct({
  library: Library,
  source: Schema.String,
  /** The library's videos tagged as imported from the source. */
  total: Schema.Number,
  playable: Schema.Number,
  encoding: Schema.Array(Schema.Struct({ video: Schema.String, title: Schema.String, source: Schema.String })),
  failed: Schema.Array(Schema.Struct({ video: Schema.String, title: Schema.String, source: Schema.String })),
});
export type ImportStatus = typeof ImportStatus.Type;

/** Videos, and their size and length where the source says: `bytes` sums `sized` of them, `seconds` sums `timed`. */
const Amount = {
  videos: Schema.Number,
  bytes: Schema.optionalKey(Schema.Number),
  sized: Schema.optionalKey(Schema.Number),
  seconds: Schema.optionalKey(Schema.Number),
  timed: Schema.optionalKey(Schema.Number),
};

export const ImportPreview = Schema.Struct({
  source: Schema.String,
  connection: Schema.String,
  folder: Schema.optionalKey(Schema.String),
  /** Every video the connection can see (in the folder, if one was named). */
  total: Schema.Struct(Amount),
  /** Per folder at the source; videos in none are `unfiled`. Empty for a source without folders. */
  folders: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, ...Amount })),
  unfiled: Schema.optionalKey(Schema.Struct(Amount)),
  /** Beyond Stream's limits (length, resolution): an import would leave them. */
  unsupported: Schema.Number,
  /** With `--library`: what it holds from the source already, by the tags on its videos, and what's left. */
  library: Schema.optionalKey(
    Schema.Struct({
      id: VideoLibraryId,
      name: Schema.String,
      alreadyImported: Schema.Number,
      encoding: Schema.Number,
      failedOnStream: Schema.Number,
      toImport: Schema.Struct(Amount),
    }),
  ),
  /**
   * With `--library`, when it transcribes new videos itself: about what that
   * would cost for the videos left to import, in US dollars (a range, since
   * the spoken language is detected). Encoding is free.
   */
  transcription: Schema.optionalKey(
    Schema.Struct({
      languages: Schema.Array(Schema.String),
      minutes: Schema.Number,
      /** Videos left whose length the source doesn't say: not counted. */
      untimed: Schema.Number,
      cost: Schema.Struct({ min: Schema.Number, max: Schema.Number }),
      summary: Schema.String,
    }),
  ),
});
export type ImportPreview = typeof ImportPreview.Type;

/** A saved connection, as `connect` and `connections list` show it: never a value. */
export const ImportConnection = Schema.Struct({
  /** `source:name`: what an import's `--connection` takes. */
  connection: Schema.String,
  source: Schema.String,
  name: Schema.String,
  savedAt: Schema.String,
  /** Where its values are: `macOS Keychain`, `Secret Service`, or a file only you can read. */
  store: Schema.String,
  /** The fields it holds, by flag (`vimeo-token`): their names only. */
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ImportConnection = typeof ImportConnection.Type;

export const ImportConnections = Schema.Struct({ connections: Schema.Array(ImportConnection) });
export type ImportConnections = typeof ImportConnections.Type;

export const ImportConnectionRemoved = Schema.Struct({ connection: Schema.String, removed: Schema.Boolean });
export type ImportConnectionRemoved = typeof ImportConnectionRemoved.Type;

export const ImportSources = Schema.Struct({
  sources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      folders: Schema.Boolean,
      tag: Schema.String,
      /** How a person saves a connection to it, once, on their machine: imports and previews then name it. */
      connect: Schema.String,
      credentials: Schema.Array(
        Schema.Struct({
          flag: Schema.String,
          env: Schema.Array(Schema.String),
          secret: Schema.Boolean,
          required: Schema.Boolean,
        }),
      ),
    }),
  ),
});
export type ImportSources = typeof ImportSources.Type;

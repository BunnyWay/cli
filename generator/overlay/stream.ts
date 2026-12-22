/**
 * Stream: video libraries (core API), and videos, collections, captions and
 * statistics (Stream API, video.bunnycdn.com), with the library's security
 * settings and its per-library API key.
 *
 * Owner: the Stream team (see .github/CODEOWNERS).
 * Specs: specs/core.json (tag Stream Video Library), specs/stream.json, and
 * specs/stream-live.json (Stream Live, hand-cut until the public spec has it).
 */
import { kebab } from "../naming.ts";
import { readTable } from "./content.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay, RuleOverlay } from "./types.ts";

const STREAM = {
  name: "stream",
  description: "Manage Stream video libraries, videos, collections and captions",
  docs: "https://bunny.net/docs/stream",
  dashboard: "/stream",
};

/** The bunny.jsonc section a project links its video library through: `"stream": { "videos": { "id": 123 } }`. */
const STREAM_SECTION = "stream";

/** A video library, picked from the account's (by id or name), or the one bunny.jsonc's `stream` section links. */
const library = {
  name: "library",
  schema: "VideoLibraryId",
  choices: { from: "stream.libraries.list", value: "Id", title: "{Name} ({Id})" },
} as const;

/** A video in the library, by its GUID. */
const videoField: FieldOverlay = {
  key: "video",
  type: "string",
  required: true,
  positional: true,
  description: "The video's id (its GUID, from `bunny stream videos list`)",
  ask: { message: "Video id" },
};

/**
 * `stream videos`: what the released CLI does with a library's videos
 * beyond one request each. Everything else under `stream videos` is generated.
 */
const streamVideos: ObjectOverlay = {
  path: ["stream", "videos"],
  singular: "video library",
  description: "Upload, list and manage the videos in a Stream video library",
  id: library,
  section: STREAM_SECTION,
  replaces: { upload: "stream.videos.upload", transcribe: "stream.videos.transcribe" },
  actions: [
    {
      name: "upload",
      summary: "Upload a local video file resumably, or have Stream fetch one from a URL",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "file",
          type: "string",
          positional: true,
          // Not read up front: the upload reads it a chunk at a time, so a multi-GB video costs one chunk of memory.
          local: "ranges",
          description: "The local video file to upload",
        },
        {
          key: "url",
          type: "string",
          pattern: { regex: "https?://.+", message: "An http(s) URL Stream can fetch" },
          description: "A URL Stream fetches the video from, instead of a file",
        },
        {
          key: "title",
          type: "string",
          description: "The video's title. Default: the file's name, or the URL's last part",
        },
        {
          key: "collection",
          type: "string",
          description: "The collection to put it in, by id (`bunny stream collections list`)",
        },
        {
          key: "thumbnailTime",
          type: "integer",
          description: "Where in the video, in milliseconds, its thumbnail is taken from",
        },
        { key: "wait", type: "boolean", default: false, description: "Wait until Stream has finished encoding it" },
      ],
      rules: [
        {
          when: [
            { field: "file", set: true },
            { field: "url", set: true },
          ],
          message: "Upload a file or --url, not both",
        },
        {
          when: [
            { field: "file", set: false },
            { field: "url", set: false },
          ],
          message: "Name a video file to upload, or --url for Stream to fetch",
        },
      ],
      // Stream's resumable upload endpoint (TUS) isn't in its spec, so it goes through the Web port.
      handler: "stream.videos.upload",
      output: "UploadedVideo",
      needs: ["web"],
    },
    {
      name: "transcribe",
      summary: "Transcribe a video's audio into captions (paid), saying what it will cost first",
      target: "one",
      readOnly: false,
      fields: [
        videoField,
        {
          key: "languages",
          type: "list",
          description: "Caption languages to make, ISO 639-1 codes such as en,de. Default: the library's",
        },
        { key: "sourceLanguage", type: "string", description: "The language spoken in the video. Default: detected" },
        { key: "title", flag: "generate-title", type: "boolean", description: "Generate the video's title too" },
        {
          key: "description",
          flag: "generate-description",
          type: "boolean",
          description: "Generate the video's description too",
        },
        { key: "chapters", flag: "generate-chapters", type: "boolean", description: "Generate chapters too" },
        { key: "moments", flag: "generate-moments", type: "boolean", description: "Generate moments too" },
        {
          key: "overwrite",
          type: "boolean",
          default: false,
          description: "Transcribe again over an existing transcription (billed again)",
        },
      ],
      handler: "stream.videos.transcribe",
      output: "Transcription",
    },
    {
      name: "embed",
      summary: "Print a video's player embed URL and iframe, signed when the library requires embed tokens",
      target: "one",
      readOnly: true,
      fields: [
        videoField,
        {
          key: "expires",
          type: "string",
          default: "1h",
          pattern: { regex: "^[1-9][0-9]*[smhd]?$", message: "A duration such as 30m, 1h or 7d" },
          description: "How long a signed URL stays valid, e.g. 30m, 1h, 7d (only when the library signs embeds)",
        },
        { key: "autoplay", type: "boolean", description: "Start playing on load (most browsers want --muted too)" },
        { key: "muted", type: "boolean", description: "Start muted" },
        { key: "loop", type: "boolean", description: "Play again from the start when it ends" },
        { key: "preload", type: "boolean", description: "Load the video before play is pressed" },
        {
          key: "responsive",
          type: "boolean",
          default: true,
          description: "Fill the width of the page, keeping 16:9; off, a fixed 640x360 iframe",
        },
        { key: "start", type: "integer", description: "Start this many seconds in" },
        { key: "captions", type: "string", description: "Captions shown by default, by language code, e.g. en" },
      ],
      handler: "stream.videos.embed",
      output: "VideoEmbed",
    },
  ],
};

/**
 * Where a library's videos are stored: its storage zone's main region (always
 * DE for Stream) and its replicas. Replicas can be added, never removed.
 */
const REPLICATION = {
  main: "DE",
  regions: ["DE", "UK", "SE", "NY", "LA", "SG", "SYD", "BR", "JH"],
} as const;

/**
 * `stream libraries replication-regions`: the library's storage replicas. The
 * library update has no field for them; they're its storage zone's
 * `ReplicationZones`, sent as the zone's current replicas plus the new ones.
 */
const streamReplication: ObjectOverlay = {
  path: ["stream", "libraries", "replication-regions"],
  singular: "video library",
  description: "The regions a video library's storage is replicated to",
  id: library,
  section: STREAM_SECTION,
  actions: [
    {
      name: "list",
      summary: "Show the regions a library's videos are stored in, and the ones it could add",
      target: "one",
      readOnly: true,
      handler: "stream.libraries.replication.list",
      args: REPLICATION,
      output: "LibraryReplication",
    },
    {
      name: "add",
      summary: "Replicate a library's storage to more regions (billed per region; they can't be removed)",
      target: "one",
      readOnly: false,
      // Not undoable: a replica can't be removed, and each is billed for storage.
      destructive: true,
      fields: [
        {
          key: "regions",
          type: "list",
          required: true,
          description: `Region codes to add: ${REPLICATION.regions.filter((code) => code !== REPLICATION.main).join(", ")}`,
          ask: { message: "Regions to add (comma separated)" },
        },
      ],
      handler: "stream.libraries.replication.add",
      args: REPLICATION,
      output: "LibraryReplication",
    },
  ],
};

/** A field one import source needs, as content/stream/import-sources.jsonc writes it. */
interface SourceFieldEntry {
  readonly key: string;
  readonly description: string;
  readonly env: ReadonlyArray<string>;
  readonly type?: "string" | "integer" | "boolean";
  readonly secret?: boolean;
  readonly required?: boolean;
  /** Asked for at a terminal when it's missing (`bunny stream import connect`). */
  readonly ask?: string;
}

/** The platforms `stream import` moves a library in from, with the fields each needs. */
const IMPORT_SOURCES =
  readTable<
    Readonly<
      Record<
        string,
        {
          readonly label: string;
          readonly connection: ReadonlyArray<SourceFieldEntry>;
          readonly run?: ReadonlyArray<SourceFieldEntry>;
        }
      >
    >
  >("stream/import-sources.jsonc");

/** The platforms as the handlers take them, in `args`: without their fields. */
const SOURCES = Object.fromEntries(
  Object.entries(IMPORT_SOURCES).map(([id, { connection: _, run: __, ...source }]) => [id, source]),
);
const SOURCE_IDS = Object.keys(IMPORT_SOURCES);

/** A source's field as an action's: asked for only when it's that source's. */
const sourceField =
  (source: string) =>
  ({ key, description, env, type = "string", secret, required, ask }: SourceFieldEntry) => ({
    key,
    flag: kebab(key),
    type,
    description: `${IMPORT_SOURCES[source]?.label}: ${description}`,
    env: [...env],
    ...(secret ? { secret: true } : {}),
    ...(ask ? { ask: { message: ask, when: [{ field: "source", equals: source }] } } : {}),
    source,
    needed: required ?? false,
  });

const CONNECTION_FIELDS = Object.entries(IMPORT_SOURCES).flatMap(([id, source]) =>
  source.connection.map(sourceField(id)),
);
const RUN_FIELDS = Object.entries(IMPORT_SOURCES).flatMap(([id, source]) => (source.run ?? []).map(sourceField(id)));

const SOURCE_FIELDS = [...CONNECTION_FIELDS, ...RUN_FIELDS];

/** As an action's field: without what only the overlay uses. */
const asField = ({ source: _, needed: __, ...field }: (typeof SOURCE_FIELDS)[number]): FieldOverlay => field;

/** Each source's required credentials, as rules: checked before anything is saved or sent. */
const connectionRules: ReadonlyArray<RuleOverlay> = CONNECTION_FIELDS.filter((field) => field.needed).map((field) => ({
  when: [
    { field: "source", equals: field.source },
    { field: field.key, set: false },
  ],
  message: `${IMPORT_SOURCES[field.source]?.label} needs --${field.flag}${field.env ? ` (or $${field.env.join(" or $")})` : ""}`,
}));

const sourceChoice: FieldOverlay = {
  key: "source",
  type: "choice",
  values: [...SOURCE_IDS],
  required: true,
  description: `Where the videos are: ${SOURCE_IDS.join(", ")}`,
  ask: {
    message: "Import from",
    choices: { fixed: Object.entries(IMPORT_SOURCES).map(([id, { label }]) => ({ title: label, value: id })) },
  },
};

/**
 * A saved connection, by `source:name`: what an import or a preview reads
 * the source with. The pattern is `CONNECTION_REF` in
 * `@bunny.net/domain`'s `kernel/ports/vault.ts` (a test keeps them equal).
 * The CLI also takes a bare source here (`--connection vimeo`), with its
 * credentials from `connect`'s flags or variables, held for the run only.
 */
const connectionField: FieldOverlay = {
  key: "connection",
  type: "string",
  required: true,
  pattern: {
    regex: "[a-z0-9]+:[a-z0-9][a-z0-9_-]{0,63}",
    message: "name a saved connection as source:name (vimeo:work); see `bunny stream import connections list`",
  },
  description:
    "A connection saved with `bunny stream import connect`, as source:name (vimeo:work). On the command line, a bare source (vimeo) takes its credentials from flags or the environment for this run only",
  connection: { savedBy: "connect" },
  ask: { message: "Import from" },
};

const folderField: FieldOverlay = {
  key: "folder",
  type: "string",
  description:
    "Only this folder of the source (Vimeo, S3, Wistia and Brightcove): its id from `stream import preview`, or for S3 a path under --s3-prefix",
};

/**
 * `stream import`: moving a video library in from another platform. One
 * engine for every source: list the source's videos, skip those already in
 * the library (each import is tagged with the source's id, so a second run
 * is a resume), make a collection for each folder, and have Stream fetch
 * each video by URL. A source's credentials are saved once on this machine
 * (`connect`), are never printed, and never go in bunny.jsonc; an import or
 * a preview names the connection, so it takes no secret, and an agent can
 * run it through `bunny mcp` without the credentials reaching its model.
 */
const streamImport: ObjectOverlay = {
  path: ["stream", "import"],
  singular: "video library",
  description:
    "Import videos into a Stream library from Vimeo, S3, Wistia, Mux, Cloudflare Stream, JW Player or Brightcove",
  id: library,
  section: STREAM_SECTION,
  actions: [
    {
      name: "connect",
      summary: "Save a source's credentials on this machine as a connection, for imports and previews to name",
      target: "none",
      readOnly: false,
      fields: [
        { ...sourceChoice, positional: true },
        {
          key: "name",
          type: "string",
          default: "default",
          pattern: {
            regex: "[a-z0-9][a-z0-9_-]{0,63}",
            message: "a name is lower case letters, digits, - and _ (work, client-a)",
          },
          description: "What to call it: the import names it as source:name (vimeo:work). Default: default",
        },
        ...CONNECTION_FIELDS.map(asField),
      ],
      // An S3 endpoint being https is checked in code.
      rules: [...connectionRules, { handler: "stream.import.connection" }],
      handler: "stream.import.connect",
      args: { sources: SOURCES },
      output: "ImportConnection",
      needs: ["vault"],
    },
    {
      name: "preview",
      summary:
        "Show what a saved connection would import: videos per folder, size and length where the source says, what a library holds already, and any transcription cost",
      target: "none",
      readOnly: true,
      fields: [
        connectionField,
        folderField,
        {
          key: "library",
          type: "string",
          description:
            "A library's id or name, to compare with: how many it holds already, and what transcribing the rest would cost",
        },
        {
          key: "videos",
          type: "boolean",
          default: false,
          description: "List every video too: id, title, folder, length and size",
        },
        ...RUN_FIELDS.filter((field) => field.key !== "urlTtl").map(asField),
      ],
      rules: [{ handler: "stream.import.limits" }],
      handler: "stream.import.preview",
      args: { sources: SOURCES },
      output: "ImportPreview",
      tables: ["folders", "videos"],
      needs: ["web", "vault"],
    },
    {
      name: "start",
      summary: "Import a saved connection's videos into a library, skipping those imported already",
      target: "one",
      readOnly: false,
      fields: [
        connectionField,
        folderField,
        {
          key: "limit",
          type: "integer",
          description: "Hand at most this many videos to Stream in this run; run it again for the rest",
        },
        {
          key: "concurrency",
          type: "integer",
          description:
            "Videos handed to Stream at once, 1-20. Default: 3, or the source's gentler pace for a large import",
        },
        {
          key: "delay",
          type: "integer",
          description: "Seconds between starting two videos, 0-600. Default: 0, or the source's for a large import",
        },
        {
          key: "cleanFailed",
          type: "boolean",
          default: false,
          description:
            "Delete copies Stream failed on before importing those videos again, and import the ones it refused for good",
        },
        {
          key: "retryStalled",
          type: "boolean",
          default: false,
          description: "Delete copies stuck at zero bytes for over half an hour, and import those videos again",
        },
        {
          key: "wait",
          type: "boolean",
          default: false,
          description: "Wait until Stream has encoded every video, and fail if it couldn't",
        },
        {
          key: "waitTimeout",
          type: "integer",
          default: 360,
          description: "With --wait: minutes to wait at most, 1-10080. Default: 360",
        },
        ...RUN_FIELDS.map(asField),
      ],
      // Ranges (concurrency 1-20, delay 0-600, url-ttl, wait-timeout), and a folder only for a source with folders, are checked in code.
      rules: [{ handler: "stream.import.limits" }],
      handler: "stream.import.start",
      args: { sources: SOURCES },
      output: "ImportRun",
      tables: ["queued", "failedOnStream", "unsupported"],
      needs: ["web", "vault"],
      confirms: true,
      offers: "stream.libraries.create",
    },
    {
      name: "status",
      summary:
        "Show how a library's imported videos are doing: encoded, encoding, stalled and failed (exits with 1 if any failed)",
      target: "one",
      readOnly: true,
      fields: [
        {
          key: "source",
          type: "choice",
          values: [...SOURCE_IDS],
          description: `Where they were imported from (${SOURCE_IDS.join(", ")}). Default: the only one the library has videos from`,
        },
      ],
      // Reads the library's videos and their source tags, so it needs no saved connection.
      handler: "stream.import.status",
      args: { sources: SOURCES },
      output: "ImportStatus",
      tables: ["encoding", "failed"],
      exitCode: "exitCode",
    },
    {
      name: "sources",
      summary: "List the platforms a library can be imported from, and what connecting to each takes",
      target: "none",
      readOnly: true,
      handler: "stream.import.sources",
      args: {
        sources: SOURCES,
        fields: SOURCE_FIELDS.map(({ source, key, flag, env, secret, needed }) => ({
          source,
          key,
          flag,
          env,
          secret: secret === true,
          required: needed,
        })),
      },
      output: "ImportSources",
    },
  ],
};

/**
 * `stream import connections`: the connections saved on this machine, by
 * name and when, never a value; and removing one. The values stay where
 * `connect` put them (the OS keychain, or a file only you can read).
 */
const streamImportConnections: ObjectOverlay = {
  path: ["stream", "import", "connections"],
  singular: "connection",
  description: "The source connections saved on this machine for `bunny stream import`",
  id: library,
  actions: [
    {
      name: "list",
      summary: "List the saved connections: source, name, when each was saved and where (never a value)",
      target: "none",
      readOnly: true,
      handler: "stream.import.connections.list",
      output: "ImportConnections",
      needs: ["vault"],
    },
    {
      name: "remove",
      summary: "Remove a saved connection from this machine",
      target: "none",
      readOnly: false,
      destructive: true,
      fields: [
        {
          key: "connection",
          type: "string",
          required: true,
          positional: true,
          pattern: connectionField.pattern as NonNullable<FieldOverlay["pattern"]>,
          description: "The connection, as source:name (vimeo:work)",
          ask: { message: "Connection to remove (source:name)" },
        },
      ],
      handler: "stream.import.connections.remove",
      output: "ImportConnectionRemoved",
      needs: ["vault"],
    },
  ],
};

/** Every library settings group changes the library with `stream libraries update` and reads it back with `get`. */
const onLibrary = { update: "stream.libraries.update", read: "stream.libraries.get" } as const;

/** Both Stream APIs take the library's own key, read with the account key. */
const libraryKey = {
  param: "libraryId",
  from: "stream.libraries.get",
  field: "ApiKey",
  description: "the video library's API key",
};

export const overlay: ProductOverlay = {
  groups: {
    "Stream Video Library": STREAM,
    // Stream spec (video.bunnycdn.com)
    "Manage Videos": STREAM,
    "Manage Collections": STREAM,
    "Encoding Statistics": STREAM,
    // Stream Live (specs/stream-live.json, a hand-cut fragment: see SPECS in generator/specs.ts)
    "Manage Live Streams": STREAM,
    "Live Statistics": STREAM,
  },

  dashboard: { VideoLibraryId: "/stream/{id}" },

  commands: {
    ListVideoLibrariesEndpoint_ListVideoLibraries: "stream libraries list",
    GetVideoLibraryEndpoint_GetVideoLibrary: "stream libraries get",
    AddVideoLibraryEndpoint_AddVideoLibrary: "stream libraries create",
    UpdateVideoLibraryEndpoint_UpdateVideoLibrary: "stream libraries update",
    DeleteVideoLibraryEndpoint_DeleteVideoLibrary: "stream libraries delete",
    GetVideoLibraryLanguagesEndpoint_GetVideoLibraryLanguages: "stream libraries languages",
    AddAllowedReferrerEndpoint_AddAllowedReferrer: "stream libraries allowed-referrers add",
    RemoveAllowedReferrerEndpoint_RemoveAllowedReferrer: "stream libraries allowed-referrers remove",
    AddBlockedReferrerEndpoint_AddBlockedReferrer: "stream libraries blocked-referrers add",
    RemoveBlockedReferrerEndpoint_RemoveBlockedReferrer: "stream libraries blocked-referrers remove",
    AddWatermarkEndpoint_AddWatermark: "stream libraries watermark add",
    DeleteWatermarkEndpoint_DeleteWatermark: "stream libraries watermark delete",
    AddLiveWatermarkEndpoint_AddWatermark: "stream libraries live-watermark add",
    DeleteLiveWatermarkEndpoint_DeleteWatermark: "stream libraries live-watermark delete",
    AddLiveThumbnailEndpoint_AddThumbnail: "stream libraries live-thumbnail add",
    DeleteLiveThumbnailEndpoint_DeleteThumbnail: "stream libraries live-thumbnail delete",
    ResetVideoLibraryApiKeyEndpoint_ResetVideoLibraryApiKey: "stream libraries reset-api-key",
    ResetVideoLibraryReadOnlyApiKeyEndpoint_ResetVideoLibraryReadOnlyApiKey: "stream libraries reset-read-only-api-key",
    ResetVideoLibraryWebhookSigningSecretEndpoint_ResetVideoLibraryWebhookSigningSecret:
      "stream libraries reset-webhook-secret",
    ResetLiveAutoCreateStreamKeyEndpoint_ResetLiveAutoCreateStreamKey: "stream libraries reset-live-stream-key",
    GetDrmStatisticsEndpoint_Statistics: "stream libraries drm-stats",
    GetTranscribingStatisticsEndpoint_Statistics: "stream libraries transcribing-stats",

    // Videos, collections and captions (stream spec). The library is the first argument.
    Video_List: "stream videos list",
    Video_GetVideo: "stream videos get",
    Video_CreateVideo: "stream videos create",
    Video_UploadVideo: "stream videos upload",
    Video_FetchNewVideo: "stream videos fetch",
    Video_UpdateVideo: "stream videos update",
    Video_DeleteVideo: "stream videos delete",
    // The released CLI's words: `videos encode`, `videos smart`, `videos cleanup`, `videos stats`, `videos captions`.
    Video_ReencodeVideo: "stream videos encode",
    Video_ReencodeUsingCodec: "stream videos add-output",
    Video_Repackage: "stream videos repackage",
    Video_SetThumbnail: "stream videos thumbnail",
    Video_TranscribeVideo: "stream videos transcribe",
    Video_SmartGenerate: "stream videos smart",
    Video_GetVideoHeatmap: "stream videos heatmap",
    Video_GetVideoPlayData: "stream videos play-data",
    Video_GetVideoResolutions: "stream videos resolutions",
    Video_DeleteResolutions: "stream videos cleanup",
    Video_GetVideoStorageSize: "stream videos storage",
    Video_AddCaption: "stream videos captions add",
    Video_DeleteCaption: "stream videos captions remove",
    Collection_List: "stream collections list",
    Collection_GetCollection: "stream collections get",
    Collection_CreateCollection: "stream collections create",
    Collection_UpdateCollection: "stream collections update",
    Collection_DeleteCollection: "stream collections delete",
    Video_GetVideoStatistics: "stream videos stats",
    EncodingStatistics_GetEncodingStatistics: "stream libraries encoding-stats",

    // Live streams (stream-live spec), ordered as the lifecycle runs. The released CLI's words, but `get` for `show`.
    LiveStream_Create: "stream live create",
    LiveStream_List: "stream live list",
    LiveStream_GetByStreamId: "stream live get",
    LiveStream_GetIngestEndpoints: "stream live ingest",
    LiveStream_GetPreviewAccess: "stream live preview",
    LiveStream_StartStream: "stream live start",
    LiveStream_GetStreamStatus: "stream live status",
    LiveStream_StopStream: "stream live stop",
    LiveStream_PatchLiveStream: "stream live update",
    LiveStream_RegenerateStreamKey: "stream live rotate-key",
    LiveStream_SetThumbnail: "stream live thumbnail set",
    LiveStream_DeleteThumbnail: "stream live thumbnail remove",
    LiveStream_GetThumbnails: "stream live thumbnail history",
    LiveStream_GetBitrateHistory: "stream live bitrate",
    LiveStream_GetLatestBitrate: "stream live bitrate-now",
    LiveStream_DeleteStream: "stream live delete",
    LiveStatistics_GetEncodingStatistics: "stream live stats",
  },

  hidden: [
    // For embedding players, not managing videos. `play/heatmap` repeats `heatmap` for viewers.
    "OEmbed_GetOEmbed",
    "Video_GetVideoHeatmapData",
    // The player's own read (anonymous, by view token); `stream live preview` is the one for people.
    "LiveStream_GetStreamPlayData",
    // Replaces every setting at once; `stream live update` (PATCH) changes only what it's given.
    "LiveStream_UpdateLiveStream",
  ],

  views: {
    VideoModel: ["guid", "title", "status", "length", "views", "storageSize", "collectionId", "dateUploaded"],
    CollectionModel: ["guid", "name", "videoCount", "totalSize"],
    VideoLibraryModel: [
      "Id",
      "Name",
      "VideoCount",
      "StorageUsage",
      "TrafficUsage",
      "PullZoneId",
      "StorageZoneId",
      "DateCreated",
    ],
  },

  bodyFields: {
    // The rest are settings groups: `stream libraries security`, `encoding`, `transcribing` and `player`.
    "stream.libraries.update": ["Name", "WebhookUrl"],
  },

  agentTools: {
    "stream.videos.list": "List the videos in a Stream video library, by library id (from stream libraries list).",
  },

  destructive: [
    // The old key or secret stops working for everything that holds it.
    "stream.libraries.reset-api-key",
    "stream.libraries.reset-read-only-api-key",
    "stream.libraries.reset-live-stream-key",
    "stream.libraries.reset-webhook-secret",
    // Sites that could embed the library (or were kept out) no longer are.
    "stream.libraries.allowed-referrers.remove",
    "stream.libraries.blocked-referrers.remove",
    // Deletes stored resolution files, and maybe the original: "This cannot be undone."
    "stream.videos.cleanup",
    // The encoder's key stops working: it must be given the new one to go on broadcasting.
    "stream.live.rotate-key",
    // Viewers watching are cut off.
    "stream.live.stop",
  ],

  secretFields: [
    "ApiKey",
    "ReadOnlyApiKey",
    "ApiAccessKey",
    // Stream Live, unmarked in its spec: a live stream's (and a forwarding output's) key publishes to it; the ingest
    // URLs carry it (SRT) or are half of it (RTMP); preview access is a signed playlist and the player's token.
    "streamKey",
    "primaryIngestUrl",
    "backupIngestUrl",
    "playlistUrl",
    "playerQueryParameters",
  ],

  undeclaredSecretFields: [
    // Video libraries: returned by GET /videolibrary/{id}, missing from the schema.
    "WebhookSigningSecret",
  ],

  withheldFields: [
    // A caption file, base64: Stream's `captions add` body.
    "captionsFile",
    // A live stream's forwarding outputs: other platforms' stream keys, and SRT URLs that are credentials whole.
    "outputs",
    "rtmpOutputs",
  ],

  // A fetch's body can hold a presigned URL or a source's auth headers (an import), so it never reaches output or --verbose.
  withheldBodies: ["stream.videos.fetch"],

  prompts: {
    "stream.libraries.create": { ask: [{ field: "Name", message: "New library's name" }] },
  },

  // The API's own dry run would clash with the CLI's --dry-run (print the request, send nothing).
  flags: { "stream.videos.cleanup": { dryRun: "preview" } },

  idAliases: {
    // Stream's `/library/{libraryId}` is core's `/videolibrary/{id}`.
    LibraryId: "VideoLibraryId",
  },

  idLookups: { VideoLibraryId: { from: "stream.libraries.list", name: "Name", noun: "video library" } },

  resourceKeys: { stream: libraryKey, "stream-live": libraryKey },

  undeclaredNulls: [
    // GET /library/{id}/videos sends `"outputCodecs": null` for a video created but never uploaded.
    "VideoModel.outputCodecs",
    // A live stream's resolutions are "empty or null until the first rendition is available" (the spec's
    // own words), though its schema says never.
    "LiveStreamModel.availableResolutions",
    "PublicLiveStreamModel.availableResolutions",
  ],

  settings: {
    "stream libraries security tokens": {
      ...onLibrary,
      noun: "token authentication",
      options: {
        embed: { field: "PlayerTokenAuthenticationEnabled", description: "Signed embed (player) URLs" },
        cdn: {
          field: "EnableTokenAuthentication",
          description: "Signed CDN URLs for playlists and segments",
          // Kept on the library's pull zone, not the library.
          state: { via: "PullZoneId", command: "pullzones.get", field: "ZoneSecurityEnabled" },
        },
        "bind-ip": {
          field: "EnableTokenIPVerification",
          description: "Tie signed CDN URLs to the viewer's IP. Breaks for viewers whose IP changes mid-playback.",
          state: { via: "PullZoneId", command: "pullzones.get", field: "ZoneSecurityIncludeHashRemoteIP" },
        },
      },
      defaults: ["embed", "cdn"],
      actions: {
        // Every URL signed with the old key stops working.
        rotate: { summary: "Rotate the CDN and embed token key", body: { ResetToken: true }, destructive: true },
      },
    },
    "stream libraries security drm": {
      ...onLibrary,
      noun: "MediaCage DRM",
      options: { drm: { field: "EnableDRM", description: "MediaCage DRM" } },
    },
    "stream libraries encoding": {
      ...onLibrary,
      noun: "encoding",
      options: {
        "mp4-fallback": { field: "EnableMP4Fallback", description: "MP4 files beside the HLS stream, for old players" },
        "keep-originals": { field: "KeepOriginalFiles", description: "Keep each video's original file after encoding" },
        "early-play": { field: "AllowEarlyPlay", description: "Play a video before every resolution is encoded" },
        jit: { field: "JitEncodingEnabled", description: "Encode resolutions just in time, when first watched" },
      },
      defaults: [],
      values: {
        // The released CLI's `stream encode enable` is `stream libraries encoding set --tier premium`.
        tier: { field: "EncodingTier", description: "Encoding tier: free or premium (paid)" },
        resolutions: { field: "EnabledResolutions", description: "Resolutions to encode, e.g. 360p,720p,1080p" },
        codecs: { field: "OutputCodecs", description: "Codecs to encode, e.g. x264,vp9" },
      },
    },
    "stream libraries transcribing": {
      ...onLibrary,
      noun: "automatic transcribing",
      options: {
        transcribing: {
          field: "EnableTranscribing",
          description: "Transcribe every new video (paid, per language-minute)",
        },
        titles: { field: "EnableTranscribingTitleGeneration", description: "Generate titles from the transcript" },
        descriptions: {
          field: "EnableTranscribingDescriptionGeneration",
          description: "Generate descriptions from the transcript",
        },
        chapters: {
          field: "EnableTranscribingChaptersGeneration",
          description: "Generate chapters from the transcript",
        },
        moments: { field: "EnableTranscribingMomentsGeneration", description: "Generate moments from the transcript" },
      },
      defaults: ["transcribing"],
      values: {
        languages: { field: "TranscribingCaptionLanguages", description: "Caption languages to make, e.g. en,de" },
      },
    },
    "stream libraries player": {
      ...onLibrary,
      noun: "player",
      options: {
        heatmap: { field: "ShowHeatmap", description: "Show the watch heatmap on the timeline" },
        "remember-position": { field: "RememberPlayerPosition", description: "Resume where the viewer left off" },
        "compact-controls": { field: "EnableCompactControls", description: "Compact controls" },
        "captions-in-playlist": {
          field: "EnableCaptionsInPlaylist",
          description: "Signal captions in the HLS playlist, for native players",
        },
      },
      defaults: [],
      values: {
        language: { field: "UILanguage", description: "The player's UI language, e.g. en" },
        font: { field: "FontFamily", description: "The captions' font family, e.g. Rubik" },
        color: { field: "PlayerKeyColor", description: "The controls' colour, e.g. #FF7755" },
        "caption-color": { field: "CaptionsFontColor", description: "The captions' colour, e.g. #FFFFFF" },
        "caption-background": { field: "CaptionsBackground", description: "The captions' background, e.g. #000000" },
        "caption-size": { field: "CaptionsFontSize", description: "The captions' font size" },
        controls: { field: "Controls", description: "Controls to show, comma separated, e.g. play,progress,volume" },
        speeds: { field: "PlaybackSpeeds", description: "Playback speeds offered, comma separated, e.g. 0.5,1,1.5,2" },
        "custom-html": { field: "CustomHTML", description: "Custom HTML added to the player" },
        "player-version": { field: "PlayerVersion", description: "The player version" },
      },
      actions: {
        // The released CLI's `player reset`: the dashboard's defaults for the look and the controls. The switches,
        // custom HTML and player version are left as they are.
        reset: {
          summary: "Reset the player's language, font, colours, captions, controls and speeds to the defaults",
          body: {
            UILanguage: "en",
            FontFamily: "Rubik",
            PlayerKeyColor: "#FF7755",
            CaptionsFontColor: "#FFFFFF",
            CaptionsBackground: "#000000",
            CaptionsFontSize: 20,
            Controls: "play-large,play,progress,current-time,mute,volume,captions,settings,pip,fullscreen",
            PlaybackSpeeds: "0.5,0.75,1.0,1.25,1.5,1.75,2.0,4",
          },
          destructive: true,
        },
      },
    },
  },

  sections: {
    "stream libraries security": "Token authentication and DRM for a video library",
    "stream videos captions": "Caption files of a video, one per language",
    "stream live": "Live streams: create one, connect an encoder, go live, watch it, end it",
    "stream live thumbnail": "A live stream's thumbnail image",
  },

  objects: [streamVideos, streamReplication, streamImport, streamImportConnections],
};

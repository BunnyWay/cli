/**
 * Edge Storage: storage zones, and the storage zone business object.
 *
 * Owner: the Storage team (see .github/CODEOWNERS).
 * Spec: specs/core.json (tag Storage Zone).
 */
import { readLines, readTable } from "./content.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

/** The two storage tiers, as people type them. Every other mention is typed against these. */
const HDD = "hdd";
const SSD = "ssd";

/** Falkenstein: the one region where both tiers live, so SSD's only home and a safe default for any tier. */
export const FALKENSTEIN = "DE";

/**
 * The tier a storage zone is created on. A site asks the same question, so
 * it's declared once and shared (`sites.ts`).
 */
export const tierField: FieldOverlay = {
  key: "tier",
  type: "choice",
  values: [HDD, SSD],
  default: HDD,
  description: `${HDD} (Standard) or ${SSD} (Edge, Falkenstein only). Default: ${HDD}`,
  ask: {
    message: "Storage tier",
    choices: {
      fixed: [
        { title: "HDD (Standard)", value: HDD },
        { title: "SSD (Edge, Falkenstein only)", value: SSD },
      ],
    },
  },
};

/** Regions a zone's files are copied to. They can be added later, never removed. */
const replicasField: FieldOverlay = {
  key: "replicas",
  type: "list",
  description: "Regions to replicate the files to, e.g. NY and LA. Can be added to later, never removed",
};

/** The storage zone's invariant that SSD zones live in Falkenstein, by the name actions check it under. */
export const SSD_REGION = "storage.ssd-region";

/** What `--save-env` offers for a storage zone: env name → output path. */
const storageEnv = {
  BUNNY_STORAGE_ZONE: "name",
  BUNNY_STORAGE_PASSWORD: "connection.password",
  BUNNY_STORAGE_REGION: "connection.region",
  BUNNY_STORAGE_HOSTNAME: "connection.hostname",
  BUNNY_STORAGE_CDN_URL: "pullZones.0.url",
};

const storageZone: ObjectOverlay = {
  path: ["storage", "zones"],
  singular: "storage zone",
  description: "Edge Storage zones",
  id: { name: "id", schema: "StorageZoneId" },
  invariants: {
    // Checked by the StorageZone model (domain/src/storage/model.ts) and by create, here and in sites.ts.
    [SSD_REGION]: {
      when: [
        { field: "tier", equals: SSD },
        { field: "region", set: true },
        { field: "region", notEquals: FALKENSTEIN },
      ],
      message: `The ${SSD} tier only exists in ${FALKENSTEIN}`,
    },
  },
  replaces: { create: "storage.zones.create" },
  actions: [
    {
      name: "create",
      summary: "Create a storage zone, and the pull zone that serves it",
      target: "none",
      readOnly: false,
      fields: [
        {
          key: "name",
          type: "string",
          required: true,
          description: "Storage zone name",
          ask: { message: "Storage zone name" },
        },
        tierField,
        {
          key: "region",
          type: "string",
          required: true,
          description: "Main region code, e.g. DE",
          // Regions that take a main zone of the tier picked: a filter over storage.regions too fiddly for data.
          ask: { message: "Main region", choices: { handler: "storage.main-regions", uses: ["tier"] } },
        },
        {
          key: "pullZone",
          type: "boolean",
          description: "Create a pull zone that serves the zone",
          ask: { message: "Create a pull zone to serve it?", initial: true },
        },
        replicasField,
        {
          key: "domain",
          type: "string",
          description: "Add a custom hostname to the new pull zone (implies --pull-zone)",
          ask: {
            message: "Custom domain, e.g. cdn.example.com (Enter to skip)",
            when: [{ field: "pullZone", equals: true }],
          },
        },
      ],
      rules: [
        {
          when: [
            { field: "domain", set: true },
            { field: "pullZone", equals: false },
          ],
          message: "A custom domain needs a pull zone: drop --no-pull-zone",
        },
        { invariant: SSD_REGION },
      ],
      handler: "storage.create",
      output: "StorageZone",
      secrets: ["connection.password"],
      env: storageEnv,
    },
    {
      // Deploy-only: the generated `storage zones update` keeps the command and tool.
      name: "update",
      summary: "Add regions the zone replicates to",
      target: "one",
      readOnly: false,
      fields: [{ ...replicasField, required: true }],
      handler: "storage.update",
      output: "StorageZone",
      secrets: ["connection.password"],
    },
    {
      name: "status",
      summary: "Show one storage zone: where it is, how to connect, and the pull zones serving it",
      target: "one",
      readOnly: true,
      handler: "storage.status",
      output: "StorageZone",
      secrets: ["connection.password"],
      env: storageEnv,
    },
  ],
  deploy: {
    section: "storage",
    order: 1,
    read: "storage.status",
    document: "StorageZone",
    create: "create",
    update: "update",
    name: "name",
    fields: [
      // Not in update's fields, so neither can change once the zone exists.
      { key: "region", input: "region", at: "region" },
      { key: "tier", input: "tier", at: "tier" },
      // The API adds replicas and never removes one.
      { key: "replicas", input: "replicas", at: "replicas", merge: "grow" },
    ],
    outputs: {
      id: "id",
      name: "name",
      region: "region",
      hostname: "connection.hostname",
      password: "connection.password",
    },
  },
};

/** A path in a zone: a file, or a folder when it ends in `/`. */
const zonePath = (description: string): FieldOverlay => ({
  key: "path",
  type: "string",
  required: true,
  positional: true,
  description,
});

/**
 * The files in a storage zone. Edge Storage has its own API, which takes
 * the zone's password at the zone's regional host, so these are actions
 * over the `Files` port, not generated commands: the zone's address and
 * password come from the zone (read with the account key), uploads read
 * local files, downloads write them, and a folder is walked one listing at
 * a time. The project's linked zone (bunny.jsonc's `storage`) is the default.
 */
const storageFiles: ObjectOverlay = {
  path: ["storage", "files"],
  singular: "storage zone",
  description: "Files in a storage zone: list, upload, download, remove",
  // `--zone`, as the current CLI names it.
  id: {
    name: "zone",
    schema: "StorageZoneId",
    choices: { from: "storage.zones.list", value: "Id", title: "{Name} ({Id})" },
  },
  section: "storage",
  actions: [
    {
      name: "list",
      summary: "List the files and folders in a folder of a storage zone",
      target: "one",
      readOnly: true,
      fields: [
        { ...zonePath("The folder. Default: the zone's root"), required: false },
        {
          key: "recursive",
          type: "boolean",
          default: false,
          description: "List everything under the folder, not only what's directly in it",
        },
      ],
      handler: "storage.files.list",
      output: "ZoneFiles",
    },
    {
      name: "upload",
      summary: "Upload a local file, or every file under a local folder, to a storage zone",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "file",
          type: "string",
          positional: true,
          // Stat'ed, not read: a large file is streamed to the zone as it's read.
          local: "ranges",
          description: "The local file to upload",
        },
        {
          key: "dir",
          type: "string",
          local: "directory",
          description: "A local folder: every file under it is uploaded, keeping its place in the folder",
        },
        {
          key: "to",
          type: "string",
          description:
            "Where in the zone: a file's path, or a folder ending in /. A folder's files go under it. Default: the root",
        },
      ],
      rules: [
        {
          when: [
            { field: "file", set: true },
            { field: "dir", set: true },
          ],
          message: "Upload a file or --dir, not both",
        },
        {
          when: [
            { field: "file", set: false },
            { field: "dir", set: false },
          ],
          message: "Name a file to upload, or --dir",
        },
      ],
      handler: "storage.files.upload",
      output: "UploadedFiles",
    },
    {
      name: "download",
      summary: "Download a file, or every file under a folder (a path ending in /), from a storage zone",
      target: "one",
      readOnly: true,
      fields: [
        zonePath("The file, or a folder ending in /"),
        {
          key: "out",
          type: "string",
          description:
            "Where to write it: a file's local path, or the local folder a folder's files go in. Default: its own name, here",
        },
      ],
      handler: "storage.files.download",
      output: "DownloadedFiles",
      writes: "files",
    },
    {
      // `remove`, as the current CLI names it (and as things inside something are removed here: `apps env remove`).
      name: "remove",
      summary: "Delete a file, or a folder and everything under it (a path ending in /), from a storage zone",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [
        {
          ...zonePath("The file, or a folder ending in /"),
          // Emptying a whole zone is deleting it in all but name, which `storage zones delete` says plainly.
          pattern: { regex: "(?!/*$).+", message: "Name a file or folder: this doesn't empty a whole zone" },
        },
      ],
      handler: "storage.files.remove",
      output: "DeletedFiles",
    },
  ],
};

/** Client configs `storage connection --format` prints, each with its template: content/storage/formats.jsonc. */
export const CLIENT_FORMATS = readTable<
  ReadonlyArray<{ readonly id: string; readonly label: string; readonly template: string }>
>("storage/formats.jsonc").map(({ template, ...format }) => ({
  ...format,
  lines: readLines(`storage/formats/${template}`),
}));

/** The Storage SDK's `StorageRegion` member for each region code. */
const SDK_REGIONS = {
  de: "Falkenstein",
  uk: "London",
  ny: "NewYork",
  la: "LosAngeles",
  sg: "Singapore",
  se: "Stockholm",
  br: "SaoPaulo",
  jh: "Johannesburg",
  syd: "Sydney",
};

/**
 * How to reach a storage zone's files from other tools: the storage API's
 * host, the username and password FTP and the HTTP API take, and the S3
 * endpoint when the zone was made with S3. `bunny storage connection`, as
 * the released CLI's `storage zones credentials`. The password is withheld
 * unless asked for, and never shown to an agent.
 */
const storageConnection: ObjectOverlay = {
  path: ["storage"],
  singular: "storage zone",
  description: "Edge Storage",
  id: { name: "zone", schema: "StorageZoneId" },
  section: "storage",
  actions: [
    {
      name: "connection",
      summary:
        "Show how to connect to a storage zone: hostname, username, password (with --show-password), S3 endpoint",
      target: "one",
      readOnly: true,
      fields: [
        {
          key: "showPassword",
          type: "boolean",
          default: false,
          description: "Show the password (and with --save-env, save it): without, it's left out",
        },
        {
          key: "readOnly",
          type: "boolean",
          default: false,
          description: "The read-only password instead of the one that can write",
        },
        {
          key: "format",
          type: "choice",
          values: CLIENT_FORMATS.map((format) => format.id),
          description: `Print a client's config instead, password included. ${CLIENT_FORMATS.map((format) => `${format.id}: ${format.label}`).join("; ")}`,
        },
      ],
      handler: "storage.connection",
      args: { formats: CLIENT_FORMATS, sdkRegions: SDK_REGIONS },
      output: "StorageConnection",
      // A client config holds the password: an agent sees neither.
      secrets: ["password", "config"],
      text: "config",
      env: {
        BUNNY_STORAGE_ZONE: "username",
        BUNNY_STORAGE_PASSWORD: "password",
        BUNNY_STORAGE_REGION: "region",
        BUNNY_STORAGE_HOSTNAME: "hostname",
      },
    },
  ],
};

export const overlay: ProductOverlay = {
  dashboard: { StorageZoneId: "/storage/{id}" },

  groups: {
    "Storage Zone": {
      name: "storage",
      description: "Manage Edge Storage zones",
      docs: "https://bunny.net/docs/storage",
      dashboard: "/storage",
    },
  },

  commands: {
    StorageZonePublic_IndexAll: "storage zones list",
    StorageZonePublic_Index: "storage zones get",
    StorageZonePublic_Add: "storage zones create",
    StorageZonePublic_Update: "storage zones update",
    StorageZonePublic_Delete: "storage zones delete",
    StorageZonePublic_CheckAvailability: "storage zones check-availability",
    StorageZonePublic_ResetPassword: "storage zones reset-password",
    StorageZonePublic_ResetReadOnlyPassword: "storage zones reset-read-only-password",
    GetStoragezoneStatisticsEndpoint_StorageZoneStatistics: "storage zones stats",
    GetStoragezoneEgressStatisticsEndpoint_StorageZoneEgressStatistics: "storage zones egress-stats",
    StorageZonePublic_GetStorageZoneRegions: "storage regions",
  },

  views: {
    StorageZoneModel: [
      "Id",
      "Name",
      "Region",
      "ReplicationRegions",
      "ZoneTier",
      "StorageHostname",
      "StorageUsed",
      "FilesStored",
    ],
  },

  idLookups: { StorageZoneId: { from: "storage.zones.list", name: "Name" } },

  agentTools: { "storage.zones.list": "List Edge Storage zones." },

  // A new password locks out everything that used the old one.
  destructive: ["storage.zones.reset-password", "storage.zones.reset-read-only-password"],

  secretFields: ["Password", "ReadOnlyPassword"],

  objects: [storageZone, storageFiles, storageConnection],
};

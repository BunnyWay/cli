import type { Overlay } from "./types.ts";

/** `bunny storage`: zone reads and single writes generated; create, update, delete, credentials and files are hand-written. */
export default {
  api: "core",
  commands: {
    StorageZonePublic_IndexAll: "storage zones list",
    StorageZonePublic_ResetPassword: "storage zones reset-password",
    StorageZonePublic_ResetReadOnlyPassword:
      "storage zones reset-read-only-password",
    GetStoragezoneStatisticsEndpoint_StorageZoneStatistics:
      "storage zones statistics",
  },
  calls: {
    StorageZonePublic_Index: "storage.zones.get",
    StorageZonePublic_Add: "storage.zones.add",
    StorageZonePublic_Update: "storage.zones.update",
    StorageZonePublic_Delete: "storage.zones.delete",
  },
  views: {
    StorageZoneModel: [
      "Id",
      "Name",
      "Region",
      "ZoneTier",
      "StorageZoneType",
      "ReplicationRegions",
      "FilesStored",
      "StorageUsed",
    ],
  },
  dx: {
    "storage zones list": {
      describe: "List all storage zones.",
      aliases: ["ls"],
      columns: [
        "Id",
        "Name",
        "Region",
        "ZoneTier",
        "StorageZoneType",
        "FilesStored",
        "StorageUsed",
      ],
      labels: {
        Id: "ID",
        ZoneTier: "Tier",
        StorageZoneType: "S3",
        FilesStored: "Files",
        StorageUsed: "Used",
      },
      sort: "Name",
      bytes: ["StorageUsed"],
      spinner: "Fetching storage zones",
      examples: [
        ["$0 storage zones list", "List all storage zones"],
        ["$0 storage zones list --search assets", "Zones whose name matches"],
        ["$0 storage zones list --output json", "JSON output"],
      ],
    },
    "storage zones reset-password": {
      describe: "Reset a storage zone's read-write password.",
      pick: { id: { from: "storagezones.list", label: "Storage zone" } },
      confirm:
        "Reset the password of storage zone {id}? Anything using the old one stops working.",
      spinner: "Resetting password",
      success:
        'Password reset. Run "bunny storage zones credentials {id}" for the new one.',
      examples: [
        ["$0 storage zones reset-password 12345", "Reset after a leak"],
        ["$0 storage zones reset-password 12345 --force", "Without asking"],
      ],
    },
    "storage zones reset-read-only-password": {
      describe: "Reset a storage zone's read-only password.",
      positional: ["id"],
      ask: ["id"],
      confirm:
        "Reset the read-only password of storage zone {id}? Anything using the old one stops working.",
      spinner: "Resetting read-only password",
      success:
        'Read-only password reset. Run "bunny storage zones credentials {id} --read-only" for the new one.',
      examples: [
        ["$0 storage zones reset-read-only-password 12345", "Reset it"],
      ],
    },
    "storage zones statistics": {
      describe: "Show storage used and file count over time for a zone.",
      pick: { id: { from: "storagezones.list", label: "Storage zone" } },
      spinner: "Fetching statistics",
      examples: [
        [
          "$0 storage zones statistics 12345 --date-from 2026-12-01",
          "Since the 1st",
        ],
      ],
    },
  },
  pickSources: {
    "storagezones.list": "StorageZonePublic_IndexAll",
  },
} satisfies Overlay;

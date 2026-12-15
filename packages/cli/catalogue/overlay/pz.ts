import type { Overlay } from "./types.ts";

/** `bunny pz` (hidden): pull zone reads, delete and purge generated; create and link are hand-written. */
export default {
  api: "core",
  commands: {
    PullZonePublic_IndexAll: "pz list",
    PullZonePublic_Index: "pz show",
    PullZonePublic_Delete: "pz delete",
    PullZonePublic_PurgeCachePostByTag: "pz purge",
  },
  views: {
    PullZoneModel: [
      "Id",
      "Name",
      "OriginUrl",
      "Enabled",
      "Suspended",
      "Hostnames.Value",
      "StorageZoneId",
      "EdgeScriptId",
      "ZoneSecurityEnabled",
    ],
  },
  dx: {
    "pz list": {
      describe: "List all pull zones.",
      aliases: ["ls"],
      columns: ["Id", "Name", "OriginUrl", "Enabled", "Suspended"],
      spinner: "Fetching pull zones",
      examples: [
        ["$0 pz list", "List all pull zones"],
        ["$0 pz list --output json", "JSON output"],
      ],
    },
    "pz show": {
      describe: "Show pull zone details.",
      pick: { id: { from: "pullzones.list", label: "Pull zone" } },
      spinner: "Fetching pull zone",
      examples: [
        ["$0 pz show", "Pick a pull zone"],
        ["$0 pz show 12345", "Show pull zone 12345"],
      ],
    },
    "pz delete": {
      describe: "Delete a pull zone.",
      pick: { id: { from: "pullzones.list", label: "Pull zone" } },
      confirm: "Delete pull zone {id}? Its hostnames stop serving at once.",
      spinner: "Deleting pull zone",
      success: "Pull zone {id} deleted.",
      examples: [
        ["$0 pz delete", "Pick a pull zone to delete"],
        ["$0 pz delete 12345", "Delete pull zone 12345"],
        ["$0 pz delete 12345 --force", "Skip confirmation"],
      ],
    },
    "pz purge": {
      describe: "Purge cached files for a pull zone.",
      pick: { id: { from: "pullzones.list", label: "Pull zone" } },
      spinner: "Purging cache",
      success: "Cache purged for pull zone {id}.",
      examples: [
        ["$0 pz purge 12345", "Purge cache for pull zone 12345"],
        ["$0 pz purge 12345 --cache-tag images", "Purge one cache tag"],
      ],
    },
  },
} satisfies Overlay;

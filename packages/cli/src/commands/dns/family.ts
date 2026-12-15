import { group } from "@/root/tree.ts";

/** `bunny dns`: zones, records and Scriptable DNS scripts; `dns zone check-availability` is mounted from the catalogue. */
export const family = group("Manage DNS zones and records.", {
  record: group(
    "Manage the DNS records within a zone.",
    {
      list: () => import("./record/list.ts").then((m) => m.recordListLeaf),
      add: () => import("./record/add.ts").then((m) => m.recordAddLeaf),
      update: () =>
        import("./record/update.ts").then((m) => m.recordUpdateLeaf),
      remove: () =>
        import("./record/remove.ts").then((m) => m.recordRemoveLeaf),
      preset: () =>
        import("./record/preset.ts").then((m) => m.recordPresetLeaf),
      scan: () => import("./record/scan.ts").then((m) => m.recordScanLeaf),
      import: () =>
        import("./record/import.ts").then((m) => m.recordImportLeaf),
      export: () =>
        import("./record/export.ts").then((m) => m.recordExportLeaf),
    },
    { aliases: ["records", "rec"] },
  ),
  zone: group(
    "Manage DNS zones: settings, DNSSEC, logging, stats, nameservers.",
    {
      list: () => import("./zone/list.ts").then((m) => m.zoneListLeaf),
      create: () => import("./zone/create.ts").then((m) => m.zoneCreateLeaf),
      show: () => import("./zone/show.ts").then((m) => m.zoneShowLeaf),
      delete: () => import("./zone/delete.ts").then((m) => m.zoneDeleteLeaf),
      stats: () => import("./zone/stats.ts").then((m) => m.zoneStatsLeaf),
      nameservers: () =>
        import("./zone/nameservers.ts").then((m) => m.zoneNameserversLeaf),
      link: () => import("./zone/link.ts").then((m) => m.zoneLinkLeaf),
      unlink: () => import("./zone/unlink.ts").then((m) => m.zoneUnlinkLeaf),
      dnssec: group("Manage DNSSEC for a zone.", {
        enable: () =>
          import("./zone/dnssec/enable.ts").then((m) => m.dnssecEnableLeaf),
        disable: () =>
          import("./zone/dnssec/disable.ts").then((m) => m.dnssecDisableLeaf),
      }),
      logging: group("Manage DNS query logging for a zone.", {
        enable: () =>
          import("./zone/logging/enable.ts").then((m) => m.loggingEnableLeaf),
        disable: () =>
          import("./zone/logging/disable.ts").then((m) => m.loggingDisableLeaf),
      }),
    },
    { aliases: ["zones", "domain", "domains"] },
  ),
  scripts: group(
    "Manage Scriptable DNS scripts.",
    {
      init: () => import("./scripts/init.ts").then((m) => m.scriptsInitLeaf),
      create: () =>
        import("./scripts/create.ts").then((m) => m.scriptsCreateLeaf),
      deploy: () =>
        import("./scripts/deploy.ts").then((m) => m.scriptsDeployLeaf),
      attach: () =>
        import("./scripts/attach.ts").then((m) => m.scriptsAttachLeaf),
      link: () => import("./scripts/link.ts").then((m) => m.scriptsLinkLeaf),
      list: () => import("./scripts/list.ts").then((m) => m.scriptsListLeaf),
    },
    { aliases: ["script"] },
  ),
});

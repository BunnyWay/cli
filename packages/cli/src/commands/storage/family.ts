import { group } from "@/root/tree.ts";

const domainLeaves = () => import("./zone/hostnames/index.ts");

const zones = group(
  "Manage storage zones: create, list, inspect, delete.",
  {
    create: () =>
      import("./zone/create.ts").then((m) => m.storageZoneCreateLeaf),
    show: () => import("./zone/show.ts").then((m) => m.storageZoneShowLeaf),
    update: () =>
      import("./zone/update.ts").then((m) => m.storageZoneUpdateLeaf),
    delete: () =>
      import("./zone/delete.ts").then((m) => m.storageZoneDeleteLeaf),
    credentials: () =>
      import("./zone/credentials.ts").then((m) => m.storageZoneCredentialsLeaf),
    domains: group(
      "Manage custom domains for a storage zone's pull zone.",
      {
        add: () => domainLeaves().then((m) => m.storageDomainAddLeaf),
        ssl: () => domainLeaves().then((m) => m.storageDomainSslLeaf),
        list: () => domainLeaves().then((m) => m.storageDomainListLeaf),
        remove: () => domainLeaves().then((m) => m.storageDomainRemoveLeaf),
      },
      { aliases: ["hostnames"] },
    ),
  },
  // `bucket` and `buckets` for S3 muscle memory; group aliases stay out of help.
  { aliases: ["zone", "bucket", "buckets"] },
);

const files = group(
  "Manage files within a storage zone: list, upload, download, delete.",
  {
    list: () => import("./file/list.ts").then((m) => m.storageFileListLeaf),
    upload: () =>
      import("./file/upload.ts").then((m) => m.storageFileUploadLeaf),
    download: () =>
      import("./file/download.ts").then((m) => m.storageFileDownloadLeaf),
    remove: () =>
      import("./file/remove.ts").then((m) => m.storageFileRemoveLeaf),
  },
  { aliases: ["file"] },
);

/** `bunny storage`: zones (list and the single writes generated), files, link and regions. */
export const family = group("Manage Storage zones and files.", {
  zones,
  files,
  link: () => import("./link.ts").then((m) => m.storageLinkLeaf),
  unlink: () => import("./unlink.ts").then((m) => m.storageUnlinkLeaf),
  regions: () => import("./regions.ts").then((m) => m.storageRegionsLeaf),
  docs: () => import("./docs.ts").then((m) => m.storageDocsLeaf),
});

import * as BunnyStorageSDK from "@bunny.net/storage-sdk";

const region = {sdkRegion};
const sz = BunnyStorageSDK.zone.connect_with_accesskey(
  region,
  process.env.BUNNY_STORAGE_ZONE,
  process.env.BUNNY_STORAGE_PASSWORD,
);

const files = await BunnyStorageSDK.file.list(sz, "/");

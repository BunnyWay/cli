/**
 * From the API's resources to a database: the anti-corruption layer. API
 * quirks are named here, once:
 *
 * - `db.get` and `db.update` wrap the database in `{ Db }`; `db.create`
 *   answers with only its id (`DbId`).
 * - A storage region isn't something people pick: it's the one in the same
 *   region group as the first primary region (`db.regions`).
 */
import type { DatabaseV3, ListConfigV3Response } from "@bunny.net/api-client-effect-v4-database";
import { decodeObject } from "../kernel/errors.ts";
import { Database } from "./model.ts";

const OBJECT = "Database";

/** The storage region in the same group as `primary`, if the account offers one. */
export const storageRegionFor = (config: ListConfigV3Response, primary: string | undefined) => {
  const group = config.PrimaryRegions.find((region) => region.Id === primary)?.Group;
  return config.StorageRegionAvailable.find((region) => region.Group === group)?.Id;
};

export const databaseFromResources = (database: DatabaseV3) => {
  const encoded: typeof Database.Encoded = {
    id: database.Id,
    name: database.Name,
    url: database.Url,
    regions: { primary: [...database.PrimaryRegions], replicas: [...database.ReplicasRegions] },
    storageRegion: database.StorageRegion,
  };

  return decodeObject(Database, OBJECT, database.Id)(encoded);
};

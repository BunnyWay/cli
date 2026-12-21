/**
 * A static site as a person means it: a name and a URL, a pile of deploys,
 * and which one is live. The API knows none of that. It's spread across:
 *
 * | Business object | Resources                                                                |
 * | --------------- | ------------------------------------------------------------------------ |
 * | Site            | A storage zone (the site's identity) and the state file in it            |
 * | url, hostnames  | The pull zone serving the storage zone                                   |
 * | deploys, live   | `_bunny/site.json` in the zone, written by this CLI and the real one     |
 * | (routing)       | The pull zone's edge rules, pointing requests at `deploys/<live>/`       |
 *
 * The state file is the same version-2 format the real CLI (`bun-ny-cli`)
 * writes, so either CLI can deploy to a site the other made.
 *
 * The site and its summaries are here; what each command reads and answers
 * is beside it: deploy.ts, deployments.ts, domains.ts, builds.ts and ci.ts.
 */
import { Schema } from "effect";
import { SitesCreateTier } from "../../generated/inputs.ts";
import { PullZoneId, StorageZoneId } from "../../kernel/ids.ts";

/** The storage tier a site's zone is on: the storage zone's tiers, as `sites create` takes them. */
export const SiteTier = SitesCreateTier;
export type SiteTier = typeof SiteTier.Type;

/** What a path with no file gets: `index.html` with a 200 (client-side routing), the deploy's `404.html`, or neither. */
export const NotFound = Schema.Literals(["spa", "404"]);
export type NotFound = typeof NotFound.Type;

/** Where a deploy's id came from: the commit (a clean git repository), the files' hash, or `--deploy-id`. */
export const DeploySource = Schema.Literals(["git", "content", "custom"]);
export type DeploySource = typeof DeploySource.Type;

export const Deploy = Schema.Struct({
  id: Schema.NonEmptyString,
  source: DeploySource,
  createdAt: Schema.String,
  files: Schema.Int,
  bytes: Schema.Int,
  notFound: Schema.NullOr(NotFound),
});
export type Deploy = typeof Deploy.Type;

export const Hostname = Schema.Struct({
  hostname: Schema.NonEmptyString,
  /** The `<name>.b-cdn.net` every pull zone gets. */
  system: Schema.Boolean,
  certificate: Schema.Boolean,
});

export const Site = Schema.Struct({
  id: StorageZoneId,
  name: Schema.NonEmptyString,
  /** The custom domain when there is one, else the system hostname. */
  url: Schema.NullOr(Schema.String),
  domain: Schema.NullOr(Schema.String),
  storageZone: Schema.Struct({
    id: StorageZoneId,
    name: Schema.NonEmptyString,
    region: Schema.NonEmptyString,
    tier: SiteTier,
  }),
  pullZone: Schema.Struct({ id: PullZoneId, name: Schema.NonEmptyString }),
  hostnames: Schema.Array(Hostname),
  /** The deploy production serves, and the one before it (what a rollback goes back to). */
  live: Schema.NullOr(Schema.String),
  previous: Schema.NullOr(Schema.String),
  /** Newest first. */
  deploys: Schema.Array(Deploy),
}).pipe(
  Schema.check(
    Schema.makeFilter((site) => {
      const ids = new Set(site.deploys.map((deploy) => deploy.id));
      if (site.live !== null && !ids.has(site.live)) return "the live deploy is one of the site's deploys";
      if (site.previous !== null && !ids.has(site.previous)) return "the previous deploy is one of the site's deploys";
      if (site.previous !== null && site.previous === site.live) return "the previous deploy isn't the live one";
      return undefined;
    }),
  ),
);
export type Site = typeof Site.Type;

export const SiteSummary = Schema.Struct({
  id: StorageZoneId,
  name: Schema.NonEmptyString,
  url: Schema.NullOr(Schema.String),
  live: Schema.NullOr(Schema.String),
  deploys: Schema.Int,
});
export const Sites = Schema.Array(SiteSummary);

/** Which site an answer is about. */
export const SiteRef = Schema.Struct({ id: StorageZoneId, name: Schema.NonEmptyString });

/** Region codes are upper case: `--region ny` is New York. */
export const siteRegion = (region: string) => region.toUpperCase();

/** Zone names are global across bunny.net, so a random suffix keeps one account's create from colliding with another's. */
export const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const SUFFIX_LENGTH = 6;

/** The storage zone's and pull zone's name: `sites-<name>-<suffix>`. */
export const zoneName = (name: string, suffix: string) => `sites-${name}-${suffix}`;

export const SiteDeleted = Schema.Struct({
  id: StorageZoneId,
  name: Schema.NonEmptyString,
  pullZone: PullZoneId,
  /** Deleted with every deploy, or kept (`--keep-storage`, its site state removed). */
  storageZone: Schema.Literals(["deleted", "kept"]),
});
export type SiteDeleted = typeof SiteDeleted.Type;

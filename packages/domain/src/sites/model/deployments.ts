/** A site's deploys after the fact: list, publish (a rollback), delete and prune. */
import { Schema } from "effect";
import { Deploy, SiteRef } from "./site.ts";

/** A site's deploys: which is live, which a rollback goes back to, and every one, newest first. */
export const SiteDeploys = Schema.Struct({
  site: SiteRef,
  live: Schema.NullOr(Schema.String),
  previous: Schema.NullOr(Schema.String),
  deploys: Schema.Array(Deploy),
});
export type SiteDeploys = typeof SiteDeploys.Type;

/** What publishing a deploy did: nothing when it was live already. */
export const Published = Schema.Struct({
  site: SiteRef,
  deploy: Schema.String,
  /** False when it was already live. */
  published: Schema.Boolean,
  url: Schema.NullOr(Schema.String),
  /** What was live before, for going back again. */
  previous: Schema.NullOr(Schema.String),
  edge: Schema.Literals(["serving", "unconfirmed", "not-checked"]),
});
export type Published = typeof Published.Type;

/** What removing deploys did: their ids, and the ones a concurrent change made unremovable. */
export const DeploysRemoved = Schema.Struct({
  site: SiteRef,
  removed: Schema.Array(Schema.String),
  /** Asked for, but not there (deleting one twice is no failure). */
  missing: Schema.Array(Schema.String),
  /** For prune: how many of the newest were kept, besides the live and previous deploys. */
  keep: Schema.optionalKey(Schema.Int),
});
export type DeploysRemoved = typeof DeploysRemoved.Type;

/** How many deploys `prune` keeps besides live and previous when neither `--keep` nor the site says: the released CLI's. */
export const AUTO_PRUNE_KEEP = 0;

/** The newest `keep` stay; so do the live deploy and the rollback target, whatever their age. */
export const pruneVictims = <D extends { readonly id: string; readonly createdAt: string }>(
  deploys: ReadonlyArray<D>,
  keep: number,
  live: string | null,
  previous: string | null,
) =>
  [...deploys]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(Math.max(0, keep))
    .filter((deploy) => deploy.id !== live && deploy.id !== previous);

/** Why a deploy can't be deleted: it's served, or it's what a rollback serves. `--force` doesn't change that. */
export const deleteBlocker = (id: string, live: string | null, previous: string | null) =>
  id === live ? "live" : id === previous ? "the rollback target" : undefined;

/** A deploy by id, or the one differing only in case (ids are case-sensitive; a typo should say so). */
export const findDeploy = <D extends { readonly id: string }>(deploys: ReadonlyArray<D>, id: string) => {
  const exact = deploys.find((deploy) => deploy.id === id);
  if (exact) return { deploy: exact };
  const variant = deploys.find((deploy) => deploy.id.toLowerCase() === id.toLowerCase());
  return variant ? { variant } : {};
};

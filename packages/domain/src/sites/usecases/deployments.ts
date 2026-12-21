/**
 * The deploys a site keeps, all recorded in its state file: list them,
 * publish one again (a rollback), delete one, prune old ones.
 */
import { CommandInputError, Files } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type {
  SitesDeploymentsDeleteInput,
  SitesDeploymentsPruneInput,
  SitesDeploymentsPublishInput,
} from "../../generated/inputs.ts";
import { Incomplete, stoppedAt } from "../../kernel/errors.ts";
import type { StorageZoneId } from "../../kernel/ids.ts";
import * as Storage from "../../storage/index.ts";
import { deployPrefix, siteFromResources } from "../mapping.ts";
import {
  AUTO_PRUNE_KEEP,
  type DeploysRemoved,
  deleteBlocker,
  findDeploy,
  type Published,
  pruneVictims,
  type SiteDeploys,
} from "../model/deployments.ts";
import { goLive } from "./deploy.ts";
import { facts, type Parts, readParts, ref, writeState } from "./state.ts";

/** A site's deploys, newest first, with the live one and the rollback target. */
export const listDeploys = (id: StorageZoneId) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const site = yield* siteFromResources(facts(parts.zone), parts.pullZone, parts.state);
    const deploys: SiteDeploys = { site: ref(parts), live: site.live, previous: site.previous, deploys: site.deploys };
    return deploys;
  });

const unknownDeploy = (parts: Parts, wanted: string, variant: { readonly id: string } | undefined) =>
  new CommandInputError({
    message: `${parts.state.name} has no deploy ${wanted}${variant ? `: did you mean ${variant.id}? Deploy ids are case-sensitive` : ""}`,
    hint: "List them with `bunny sites deployments list`.",
  });

/**
 * Make one of a site's deploys live again, without moving a file: a rollback
 * when it's an earlier one (`--previous` is the one live before). The edge
 * rules point at it, the cache is purged and the edge is waited for, as at
 * the end of a deploy. Publishing the live deploy changes nothing.
 */
export const publishDeploy = (id: StorageZoneId, input: SitesDeploymentsPublishInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const { state } = parts;
    const wanted = input.previous ? state.previous : input.deploy;
    if (wanted === undefined) {
      return yield* new CommandInputError({
        message: `${state.name} has no previous deploy to roll back to`,
        hint: "List its deploys with `bunny sites deployments list`, and publish one by id.",
      });
    }
    const { deploy, variant } = findDeploy(state.deploys, wanted);
    if (!deploy) return yield* unknownDeploy(parts, wanted, variant);
    const url = (yield* siteFromResources(facts(parts.zone), parts.pullZone, state)).url;
    if (state.current === deploy.id) {
      const unchanged: Published = {
        site: ref(parts),
        deploy: deploy.id,
        published: false,
        url,
        previous: state.previous ?? null,
        edge: "not-checked",
      };
      return unchanged;
    }
    const { final, edge } = yield* goLive(parts, state, deploy.id, deploy.notFound ?? null, input.wait);
    const published: Published = {
      site: ref(parts),
      deploy: deploy.id,
      published: true,
      url,
      previous: final.previous ?? null,
      edge,
    };
    return published;
  });

/**
 * Delete deploys' files, then their records. Files first: a deploy whose
 * files are half gone must not stay publishable. A failure part-way records
 * what went, and is `Incomplete`.
 */
const removeDeploys = (parts: Parts, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const files = yield* Files;
    const where = Storage.zoneAddress(parts.zone);
    const removed: Array<string> = [];
    const record = Effect.suspend(() =>
      removed.length === 0
        ? Effect.void
        : writeState(where, {
            ...parts.state,
            deploys: parts.state.deploys.filter((deploy) => !removed.includes(deploy.id)),
          }),
    );
    for (const deployId of ids) {
      const gone = yield* files.remove(where, `${deployPrefix(deployId)}/`).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          record.pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.fail(stoppedAt(`Deleting deploy ${deployId}'s files`, { deleted: [...removed] })(error)),
            ),
          ),
        ),
      );
      if (gone) removed.push(deployId);
    }
    yield* record.pipe(
      Effect.mapError(
        (error) =>
          new Incomplete({
            step: `Recording that ${removed.join(", ")} ${removed.length === 1 ? "is" : "are"} gone`,
            reason: `${error.message}. Don't publish them: their files are deleted`,
            completed: { deleted: [...removed] },
          }),
      ),
    );
    return removed;
  });

/** Delete one deploy. Never the live one or the rollback target; one that's gone already is nothing to do. */
export const deleteDeploy = (id: StorageZoneId, input: SitesDeploymentsDeleteInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const { state } = parts;
    const { deploy, variant } = findDeploy(state.deploys, input.deploy);
    if (!deploy && variant) return yield* unknownDeploy(parts, input.deploy, variant);
    if (!deploy) {
      const none: DeploysRemoved = { site: ref(parts), removed: [], missing: [input.deploy] };
      return none;
    }
    const blocker = deleteBlocker(deploy.id, state.current ?? null, state.previous ?? null);
    if (blocker) {
      return yield* new CommandInputError({
        message: `Deploy ${deploy.id} is ${blocker}, so it can't be deleted`,
        hint: "Publish another deploy first, or prune with `bunny sites deployments prune`.",
      });
    }
    const removed = yield* removeDeploys(parts, [deploy.id]);
    const result: DeploysRemoved = { site: ref(parts), removed, missing: [] };
    return result;
  });

/**
 * Delete a site's old deploys: all but the newest `keep` (the flag, else the
 * site's own `keep`, else 0), never the live one or the rollback target.
 */
export const pruneDeploys = (id: StorageZoneId, input: SitesDeploymentsPruneInput) =>
  Effect.gen(function* () {
    if (input.keep !== undefined && input.keep < 0) {
      return yield* new CommandInputError({ message: "--keep: a number of deploys to keep, 0 or more" });
    }
    const parts = yield* readParts(id);
    const { state } = parts;
    const keep = input.keep ?? (typeof state.keep === "number" ? state.keep : AUTO_PRUNE_KEEP);
    const victims = pruneVictims(state.deploys, keep, state.current ?? null, state.previous ?? null).map(
      (deploy) => deploy.id,
    );
    const removed = yield* removeDeploys(parts, victims);
    const result: DeploysRemoved = { site: ref(parts), removed, missing: [], keep };
    return result;
  });

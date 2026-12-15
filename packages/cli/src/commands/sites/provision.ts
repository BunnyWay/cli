import { basename } from "node:path";
import { Effect } from "effect";
import type { CoreClient } from "@/commands/storage/api.ts";
import {
  SSD_PRIMARY_REGION,
  type ZoneTierChoice,
} from "@/commands/storage/constants.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { createSite, type SiteContext } from "./api.ts";
import { isValidSiteName } from "./constants.ts";
import { saveSiteLink } from "./interactive.ts";
import { refuse, withProgress } from "./runtime.ts";

const SITE_NAME_RULES =
  "Use 3-47 lowercase letters, digits, and dashes (no leading/trailing dash).";

/** Best-effort site name from the current directory, or undefined if it can't be one. */
export function suggestSiteName(): string | undefined {
  const base = basename(process.cwd())
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return isValidSiteName(base) ? base : undefined;
}

/** Resolve a site name: normalize a passed one, else prompt (defaulting to the directory name); fails with `missingHint` when none is available and nobody can be asked. */
export const promptSiteName = (
  nameArg: string | undefined,
  interactive: boolean,
  missingHint = "Pass one: bunny sites create <name>.",
) =>
  Effect.gen(function* () {
    let name = nameArg?.trim().toLowerCase();
    if (!name && interactive) {
      const suggestion = suggestSiteName();
      const value = yield* Effect.orElseSucceed(
        (yield* Prompt).text({
          message: "Site name:",
          ...(suggestion ? { initial: suggestion } : {}),
          validate: (v: string) =>
            isValidSiteName(String(v).trim().toLowerCase()) || SITE_NAME_RULES,
        }),
        () => undefined,
      );
      name = value?.trim().toLowerCase();
    }
    if (!name) {
      return yield* refuse("Site name is required.", missingHint);
    }
    if (!isValidSiteName(name)) {
      return yield* refuse(
        `"${nameArg ?? name}" is not a valid site name.`,
        SITE_NAME_RULES,
      );
    }
    return name;
  });

// Edge (SSD) storage only exists in one region, and the API rewrites the region silently, so a conflicting `--region` is rejected instead.
// Normalizes an explicit region only; without one, createSite picks the default for a fresh zone and a resumed zone keeps its own.
export function resolveSiteRegion(
  region: string | undefined,
  tier?: ZoneTierChoice,
): string | undefined {
  if (!region) return undefined;
  const main = region.toUpperCase();
  if (tier === "ssd" && main !== SSD_PRIMARY_REGION) {
    throw new UserError(
      `The Edge (SSD) tier is only available with ${SSD_PRIMARY_REGION} as the storage region, but --region ${region} was given.`,
      `Drop --region to use ${SSD_PRIMARY_REGION}, or pass --tier hdd to keep ${main}.`,
    );
  }
  return main;
}

/** Run {@link createSite} under a spinner whose text tracks each provisioning step. */
export const createSiteWithProgress = (opts: {
  coreClient: CoreClient;
  name: string;
  region?: string;
  tier?: ZoneTierChoice;
}) =>
  Effect.flatMap(
    fromLegacy(() => resolveSiteRegion(opts.region, opts.tier)),
    (region) =>
      withProgress(`Creating site "${opts.name}"...`, (relabel) =>
        createSite({
          coreClient: opts.coreClient,
          name: opts.name,
          region,
          tier: opts.tier,
          onStep: relabel,
        }),
      ),
  );

export const createLinkedSite = (opts: {
  coreClient: CoreClient;
  name: string;
  region?: string;
  tier?: ZoneTierChoice;
}) =>
  Effect.gen(function* () {
    const site: SiteContext = yield* createSiteWithProgress(opts);
    saveSiteLink(site.state);
    yield* (yield* Output).success(`Created site "${opts.name}".`);
    return site;
  });

import {
  createComputeClient,
  createCoreClient,
} from "@bunny.net/openapi-client";
import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { clientOptions } from "@/core/client-options.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { loadManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type CoreClient,
  fetchStorageZone,
  resolveStorageZone,
  type StorageZoneModel,
} from "../storage/api.ts";
import {
  classifySiteZone,
  fetchSystemHostname,
  migrateSite,
  siteFiles,
  warnAfterPromote,
  type ZoneState,
} from "./api.ts";
import {
  productionUrl,
  SITES_MANIFEST,
  type SiteManifest,
} from "./constants.ts";
import { sitePositional } from "./interactive.ts";
import { sites, step, withProgress } from "./runtime.ts";

interface MigrateArgs {
  site?: string;
  force?: boolean;
}

// No picker or name scan: `selectSite` can't see these sites at all, and whoever reaches for this command already knows which one is stuck.
async function selectZone(
  client: CoreClient,
  ref?: string,
): Promise<StorageZoneModel> {
  if (ref) return resolveStorageZone(client, ref);
  const { id } = loadManifest<SiteManifest>(SITES_MANIFEST);
  if (!id) {
    throw new UserError(
      "No site specified and no linked site found.",
      "Pass the site's storage zone name or ID (see `bunny storage zones list`).",
    );
  }
  return fetchStorageZone(client, id);
}

function requireLegacy(
  zone: ZoneState,
  ref: string,
): Extract<ZoneState, { kind: "legacy" }> {
  if (zone.kind === "legacy") return zone;
  if (zone.kind === "current") {
    throw new UserError(
      `Site "${zone.state.name}" is already on the edge-rule architecture.`,
      "Deploy it as usual with `bunny sites deploy`.",
    );
  }
  throw new UserError(
    `"${ref}" is not a router-era site.`,
    "Only sites created before edge rules replaced the router script need migrating.",
  );
}

// Hidden and deliberately minimal: it exists for the sites deployed before edge rules replaced the router script, and comes out once they are all across.
export const sitesMigrateLeaf = toLeaf(
  sites.nativeFlow<MigrateArgs>()({
    command: "migrate [site]",
    describe: "Migrate a router-era site to the edge-rule architecture.",
    run: (args) =>
      Effect.gen(function* () {
        const { force } = args;
        const output = yield* Output;
        const { coreClient, computeClient } = yield* fromLegacy(() => {
          const config = resolveConfig(args.profile, args.apiKey, args.verbose);
          const options = clientOptions(config, args.verbose);
          return {
            coreClient: createCoreClient(options),
            computeClient: createComputeClient(options),
          };
        });

        const zone = yield* step("Resolving site...", () =>
          selectZone(coreClient, args.site),
        );
        const legacy = yield* fromLegacy(async () =>
          requireLegacy(
            await classifySiteZone(zone),
            args.site ?? String(zone.Id),
          ),
        );
        const { name } = legacy.state;

        yield* requireConfirmable(args, {
          message: `Migrating "${name}" needs a confirmation prompt.`,
          hint: "Re-run with --force to migrate non-interactively.",
        });
        const confirmed = yield* gateUnlessForced(
          force,
          `Migrate "${name}" to the edge-rule architecture? It briefly serves its raw storage origin while the rules land.`,
        );
        if (!confirmed) {
          yield* output.log("Cancelled.");
          return;
        }

        const result = yield* withProgress(
          `Migrating "${name}"...`,
          (relabel) =>
            migrateSite({
              coreClient,
              computeClient,
              legacy: legacy.state,
              expectedEtag: legacy.etag,
              storageZone: zone,
              connection: siteFiles.connect(zone),
              onStep: relabel,
            }),
        );

        yield* output.success(
          `Migrated "${name}" to the edge-rule architecture.`,
        );
        if (result.scriptError) {
          yield* output.warn(
            `Couldn't delete edge script ${result.detachedScriptId}: ${result.scriptError}`,
          );
        } else if (
          result.detachedScriptId != null &&
          result.deletedScriptId === null
        ) {
          yield* output.warn(
            `Detached edge script ${result.detachedScriptId}, but left it in place: it isn't this site's router. Remove it with \`bunny scripts delete ${result.detachedScriptId}\` if nothing else uses it.`,
          );
        }
        if (result.state.current) {
          if (result.promoted) {
            warnAfterPromote(result.promoted, result.state.current);
          }
          const systemHost = result.state.domain
            ? undefined
            : yield* fromLegacy(() =>
                fetchSystemHostname(coreClient, result.state.pullZoneId),
              );
          const production = productionUrl(result.state, systemHost);
          if (production) yield* output.info(`Production: ${production}`);
        } else {
          yield* output.info(
            "The site has no published deploy; run `bunny sites deploy`.",
          );
        }

        yield* output.warn(
          "Edge rules don't redirect `/path` to `/path/` the way the router did.",
        );
      }),
    // The old command printed no JSON document.
    json: () => undefined,
    errors: {},
  }),
  {
    hidden: true,
    positionals: { site: sitePositional },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompts", {
        alias: "f",
      }),
    },
  },
);

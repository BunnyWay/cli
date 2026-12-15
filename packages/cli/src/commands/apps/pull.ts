import { dirname } from "node:path";
import { BunnyAppConfigSchema, BunnyConfigSchema } from "@bunny.net/config";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { configPath, readBunnyConfig } from "@/core/bunny-config.ts";
import { resolveRegistryEndpoint } from "@/core/bunny-registry.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { getApp, listRegistries } from "./api.ts";
import {
  apiToConfig,
  type BunnyAppConfig,
  configExists,
  saveConfig,
} from "./config.ts";
import { APP_MANIFEST, type AppManifest } from "./constants.ts";
import { BUNNY_REGISTRY_ID } from "./docker.ts";
import { apps, confirmed, ID_DESCRIBE, linkedApp } from "./shared.ts";

// Never write live env (often secrets) into a committed file; keep the local env block, sites, and build settings instead.
function keepLocalIntent(remote: BunnyAppConfig, path: string): BunnyAppConfig {
  for (const container of Object.values(remote.app.containers)) {
    delete container.env;
  }

  const parsed = BunnyConfigSchema.safeParse(readBunnyConfig(path)?.data);
  if (!parsed.success) return remote;

  const local = parsed.data;
  if (local.sites) remote.sites = local.sites;

  const localApp = BunnyAppConfigSchema.safeParse(local);
  if (!localApp.success) return remote;

  for (const [name, container] of Object.entries(remote.app.containers)) {
    const before = localApp.data.app.containers[name];
    if (!before) continue;

    if (before.dockerfile) container.dockerfile = before.dockerfile;
    if (before.context) container.context = before.context;
    if (before.env) container.env = before.env;
  }

  return remote;
}

export const appsPullLeaf = toLeaf(
  apps.native<{ id?: string; force?: boolean }>()({
    command: "pull",
    describe: "Write the live app's settings to bunny.jsonc.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        if (yield* fromLegacy(() => configExists())) {
          const yes = yield* confirmed(
            args,
            "bunny.jsonc already exists. Overwrite with remote config?",
          );
          if (!yes) return Declined;
        }
        return { appId, profile: args.profile };
      }),
    program: ({ appId, profile }) =>
      Effect.gen(function* () {
        const { app, registries } = yield* Progress.step(
          "Pulling app config...",
        )(
          Effect.all(
            { app: getApp(appId), registries: listRegistries() },
            { concurrency: 2 },
          ),
        );
        return yield* fromLegacy(() => {
          const registryHosts = Object.fromEntries(
            registries.map((r) => [
              String(r.id),
              String(r.id) === BUNNY_REGISTRY_ID
                ? resolveRegistryEndpoint().host
                : (r.hostName ?? ""),
            ]),
          );
          const target = configPath();
          const toml = keepLocalIntent(
            apiToConfig(app as never, registryHosts),
            target,
          );
          saveConfig(toml, target);

          // Identity goes to `.bunny/app.json`, so later commands never read the legacy fields the next save strips.
          const containers: AppManifest["containers"] = {};
          for (const ct of app.containerTemplates) {
            containers[ct.name] = {
              id: ct.id,
              registry:
                ct.imageRegistryId && ct.imageRegistryId !== "0"
                  ? ct.imageRegistryId
                  : undefined,
            };
          }
          saveManifest<AppManifest>(
            APP_MANIFEST,
            { id: appId, profile: profile ?? "default", containers },
            dirname(target),
          );
          return { appId, toml };
        });
      }),
    render: ({ appId }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.success("bunny.jsonc updated from remote.");
        yield* output.dim(`Linked to ${appId} → .bunny/${APP_MANIFEST}`);
      }),
    json: ({ toml }) => toml,
    errors: {},
  }),
  {
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      force: flag.boolean("force", "Overwrite bunny.jsonc without prompting", {
        alias: "f",
      }),
    },
  },
);

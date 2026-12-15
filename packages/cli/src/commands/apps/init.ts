import { resolve } from "node:path";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import { withLegacy } from "./bridge.ts";
import { assertNotLinkedWithoutConfig, configExists } from "./config.ts";
import { normalizeRegistryFlag } from "./docker.ts";
import { liveMc } from "./mc.ts";
import { apps, canPrompt, dockerfileFrom, withBareFlag } from "./shared.ts";
import { runWalkthrough } from "./walkthrough.ts";

interface InitArgs {
  name?: string;
  region?: string;
  image?: string;
  dockerfile?: string;
  registry?: string;
  port?: number;
  command?: string;
  config?: string;
}

export const appsInitLeaf: NativeLeaf = withBareFlag(
  toLeaf(
    apps.nativeFlow<InitArgs>()({
      command: "init [image]",
      describe: "Initialize a new app config (no deploy).",
      examples: [
        ["$0 apps init", "Walk through and scaffold bunny.jsonc"],
        [
          "$0 apps init ghcr.io/me/api:v1",
          "Scaffold bunny.jsonc pointed at a pre-built image",
        ],
        [
          "$0 apps init --dockerfile",
          "Scaffold bunny.jsonc for a Dockerfile-based build",
        ],
      ],
      run: (args) =>
        Effect.flatMap(canPrompt(args.output), (interactive) =>
          withLegacy(async () => {
            const configPath = args.config
              ? resolve(process.cwd(), args.config)
              : undefined;

            if (configExists(configPath)) {
              const where = configPath ?? "this directory";
              throw new UserError(
                `A config file already exists at ${where}.`,
                "Deploy it with `bunny apps deploy`, or delete it to start over.",
              );
            }
            assertNotLinkedWithoutConfig();

            const { config: toml } = await runWalkthrough(liveMc, {
              positionalImage: args.image,
              dockerfileFlag: dockerfileFrom(args.dockerfile),
              registryFlag: normalizeRegistryFlag(args.registry),
              portOverride: args.port,
              commandOverride: args.command,
              nameOverride: args.name,
              regionFlag: args.region,
              interactive,
              buildsImage: false,
              configPath,
            });

            if (args.output !== "json") {
              logger.dim(
                "Run `bunny apps deploy` to create and deploy the app.",
              );
            }
            return toml;
          }),
        ),
      json: (toml) => toml,
      errors: {},
    }),
    {
      positionals: {
        image: positional.string(
          "image",
          "Container image reference (e.g. ghcr.io/me/api:v1). Skips the build-vs-image prompt.",
        ),
      },
      flags: {
        name: flag.string("name", "App name (skips the interactive prompt)"),
        region: flag.string(
          "region",
          "Region ID for a new app (skips the interactive prompt; required without a terminal)",
        ),
        dockerfile: flag.string(
          "dockerfile",
          "Build from Dockerfile. Pass a path or use bare flag for ./Dockerfile.",
        ),
        registry: flag.string(
          "registry",
          'Registry ID to push to, or "bunny" for the bunny.net registry',
        ),
        port: flag.number(
          "port",
          "Override the container port (affects generated Dockerfile and endpoint)",
        ),
        command: flag.string(
          "command",
          "Override the container CMD (passed as a single string, split on whitespace)",
        ),
        config: flag.string(
          "config",
          "Write the config to this path instead of ./bunny.jsonc (useful in CI / agent flows)",
        ),
      },
    },
  ),
  "dockerfile",
);

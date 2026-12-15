import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import {
  fetchRegistryNamespace,
  REGISTRY_USERNAME,
  resolveRegistryEndpoint,
} from "@/core/bunny-registry.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import {
  dockerLogin,
  ensureDockerAvailable,
  pushImage,
  tagImage,
} from "@/core/docker.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { spinning } from "../apps/bridge.ts";
import { apps } from "../apps/shared.ts";
import { buildTargetRef } from "./ref.ts";

interface PushArgs {
  image?: string;
  repository?: string;
  tag?: string;
}

export const registryPushLeaf = toLeaf(
  apps.nativeFlow<PushArgs>()({
    command: "push <image>",
    describe: "Push a local image to the bunny.net registry.",
    examples: [
      ["$0 registry push myapp:latest", "Push as myapp:latest"],
      [
        "$0 registry push myapp:dev --repository myapp --tag v1",
        "Push under an explicit repository and tag",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const json = args.output === "json";
        const { host, target } = yield* fromLegacy(async () => {
          const config = resolveConfig(args.profile, args.apiKey, args.verbose);
          if (!config.apiKey) {
            throw new UserError(
              "Not logged in.",
              'Run "bunny login" to authenticate.',
            );
          }
          const endpoint = resolveRegistryEndpoint();
          const namespace = await fetchRegistryNamespace(config, args.verbose);
          const ref = buildTargetRef(
            endpoint.host,
            namespace,
            args.image ?? "",
            args.repository,
            args.tag,
          );

          await ensureDockerAvailable();
          const key = config.apiKey;
          await spinning(`Logging in to ${endpoint.host}...`, () =>
            dockerLogin(endpoint.host, REGISTRY_USERNAME, key),
          );
          await tagImage(args.image ?? "", ref.reference);
          await pushImage(ref.reference, { quiet: json });
          return { host: endpoint.host, target: ref };
        });
        if (!json) {
          const output = yield* Output;
          yield* output.success(
            `Pushed ${target.displayRepository}:${target.tag} to ${host}`,
          );
        }
        return target;
      }),
    json: (target) => ({
      reference: target.reference,
      repository: target.displayRepository,
      tag: target.tag,
    }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      image: {
        ...positional.string(
          "image",
          "Local image to push (e.g. myapp:latest)",
        ),
        required: true,
      },
    },
    flags: {
      repository: flag.string(
        "repository",
        "Target repository (defaults to the source image name)",
      ),
      tag: flag.string("tag", "Target tag (defaults to the source image tag)"),
    },
  },
);

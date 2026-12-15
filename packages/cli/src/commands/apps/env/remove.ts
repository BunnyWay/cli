import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { setEnv } from "../api.ts";
import { apps, linkedApp } from "../shared.ts";
import { containerEnv, ENV_FLAGS } from "./container.ts";

interface RemoveArgs {
  key?: string;
  id?: string;
  container?: string;
}

export const appsEnvRemoveLeaf = toLeaf(
  apps.native<RemoveArgs>()({
    command: "remove <key>",
    describe: "Remove an environment variable.",
    prepare: (args) =>
      Effect.map(linkedApp(args.id), (appId) => ({
        appId,
        key: args.key ?? "",
        container: args.container,
      })),
    program: ({ appId, key, container }) =>
      Progress.step("Removing variable...")(
        Effect.gen(function* () {
          const current = yield* containerEnv(appId, container);
          if (!(key in current.map)) {
            return yield* new LegacyFailure({
              message: `Variable "${key}" not found.`,
            });
          }
          const { [key]: _removed, ...rest } = current.map;
          yield* setEnv(appId, current.containerId, rest);
          return key;
        }),
      ),
    render: (key) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Variable "${key}" removed.`),
      ),
    json: (key) => ({ key, removed: true }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      key: {
        ...positional.string("key", "Variable name to remove"),
        required: true,
      },
    },
    flags: ENV_FLAGS,
  },
);

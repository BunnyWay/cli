import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { setEnv } from "../api.ts";
import { apps, linkedApp } from "../shared.ts";
import { containerEnv, ENV_FLAGS } from "./container.ts";

interface SetArgs {
  key?: string;
  value?: string;
  id?: string;
  container?: string;
}

export const appsEnvSetLeaf = toLeaf(
  apps.native<SetArgs>()({
    command: "set <key> <value>",
    describe: "Set an environment variable.",
    prepare: (args) =>
      Effect.map(linkedApp(args.id), (appId) => ({
        appId,
        key: args.key ?? "",
        value: args.value ?? "",
        container: args.container,
      })),
    // Read-modify-write: the API replaces the container's whole set.
    program: ({ appId, key, value, container }) =>
      Progress.step("Setting variable...")(
        Effect.gen(function* () {
          const current = yield* containerEnv(appId, container);
          yield* setEnv(appId, current.containerId, {
            ...current.map,
            [key]: value,
          });
          return { key, value, container: container ?? "primary" };
        }),
      ),
    render: ({ key }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Variable "${key}" set.`),
      ),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      key: { ...positional.string("key", "Variable name"), required: true },
      value: {
        ...positional.string("value", "Variable value"),
        required: true,
      },
    },
    flags: ENV_FLAGS,
  },
);

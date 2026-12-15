import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { sandboxFromName } from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  nameArg,
  refuse,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { flag, list } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { collectEnv } from "@/core/env.ts";
import { toLeaf } from "@/root/native.ts";

interface SetArgs {
  name: string;
  pairs?: ReadonlyArray<string>;
  envFile?: string;
}

export const sandboxEnvSetLeaf = toLeaf(
  sandboxCommands.native<SetArgs>()({
    command: "set <name> [pairs..]",
    describe: "Persist environment variables on a sandbox.",
    examples: [
      ["$0 sandbox env set my-sandbox NODE_ENV=production", "Set a variable"],
      ["$0 sandbox env set my-sandbox A=1 B=2", "Set multiple variables"],
      [
        "$0 sandbox env set my-sandbox --env-file .env",
        "Load variables from a dotenv file",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const vars = yield* fromLegacy(() =>
          collectEnv([...(args.pairs ?? [])], args.envFile),
        );
        if (Object.keys(vars).length === 0)
          return yield* refuse(
            "Provide at least one KEY=VALUE pair or --env-file.",
          );
        const sandbox = yield* fromLegacy(() =>
          sandboxFromName(args.name, args.profile, args.apiKey, args.verbose),
        );
        return { sandbox, vars };
      }),
    program: ({ sandbox, vars }) =>
      Progress.step("Updating environment...")(
        Effect.as(
          fromSdk(() => sandbox.setEnv(vars)),
          Object.keys(vars),
        ),
      ),
    render: (keys) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(
          `Persisted ${keys.length} variable(s): ${keys.join(", ")}`,
        );
        yield* output.info("The sandbox is redeploying to apply the change.");
      }),
    json: (keys) => ({ updated: keys }),
    errors: {},
  }),
  {
    positionals: {
      name: nameArg,
      pairs: list.positional("pairs", "Variables as KEY=VALUE"),
    },
    flags: {
      envFile: flag.string(
        "env-file",
        "Load environment variables from a dotenv file",
      ),
    },
  },
);

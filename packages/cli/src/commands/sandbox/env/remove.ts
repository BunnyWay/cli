import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { sandboxFromName } from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  nameArg,
  refuse,
  required,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { list } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface RemoveArgs {
  name: string;
  keys: ReadonlyArray<string>;
}

export const sandboxEnvRemoveLeaf = toLeaf(
  sandboxCommands.native<RemoveArgs>()({
    command: "remove <name> <keys..>",
    aliases: ["delete", "rm", "unset"],
    describe: "Remove persisted environment variables from a sandbox.",
    examples: [
      ["$0 sandbox env remove my-sandbox NODE_ENV", "Remove a variable"],
      ["$0 sandbox env rm my-sandbox A B", "Remove multiple variables"],
    ],
    prepare: (args) =>
      Effect.map(
        fromLegacy(() =>
          sandboxFromName(args.name, args.profile, args.apiKey, args.verbose),
        ),
        (sandbox) => ({ sandbox, keys: args.keys }),
      ),
    program: ({ sandbox, keys }) =>
      Effect.gen(function* () {
        const removed = yield* Progress.step("Updating environment...")(
          fromSdk(() => sandbox.unsetEnv([...keys])),
        );
        const missing = keys.filter((key) => !removed.includes(key));
        if (removed.length === 0)
          return yield* refuse(
            `No matching variable(s) to remove: ${missing.join(", ")}`,
          );
        return { removed, missing };
      }),
    render: ({ removed, missing }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(
          `Removed ${removed.length} variable(s): ${removed.join(", ")}`,
        );
        if (missing.length > 0)
          yield* output.warn(`Not set (ignored): ${missing.join(", ")}`);
        yield* output.info("The sandbox is redeploying to apply the change.");
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      name: nameArg,
      keys: required(list.positional("keys", "Variable names to remove")),
    },
  },
);

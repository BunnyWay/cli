import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { sandboxFromName } from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  nameArg,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

export const sandboxEnvListLeaf = toLeaf(
  sandboxCommands.native<{ name: string }>()({
    command: "list <name>",
    aliases: ["ls"],
    describe: "List persisted environment variables for a sandbox.",
    examples: [["$0 sandbox env list my-sandbox", "List all variables"]],
    prepare: (args) =>
      fromLegacy(() =>
        sandboxFromName(args.name, args.profile, args.apiKey, args.verbose),
      ),
    program: (sandbox) =>
      Progress.step("Fetching environment...")(fromSdk(() => sandbox.getEnv())),
    render: (env, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const keys = Object.keys(env).sort();
        if (keys.length === 0)
          return yield* output.info("No environment variables set.");
        yield* output.log(
          formatTable(
            ["Name", "Value"],
            keys.map((key) => [key, env[key] ?? ""]),
            args.output,
          ),
        );
      }),
    json: (env) => env,
    errors: {},
  }),
  { positionals: { name: nameArg } },
);

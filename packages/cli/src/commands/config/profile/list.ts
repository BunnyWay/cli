import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { loadConfigFile } from "@/config/index.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

export const profileListLeaf = toLeaf(
  authCommands.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List configured profiles.",
    examples: [
      ["$0 config profile list", "List profiles with masked API keys"],
      ["$0 config profile list --output json", "Profile names as JSON"],
    ],
    prepare: () => Effect.void,
    program: () => fromLegacy(() => loadConfigFile()?.profiles ?? {}),
    render: (profiles, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const names = Object.keys(profiles);
        if (names.length === 0)
          return yield* output.log("No profiles configured.");
        yield* output.log(
          formatTable(
            ["Name", "API Key"],
            names.map((name) => {
              const key = profiles[name]?.api_key ?? "";
              const masked =
                key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : "••••";
              return [name, masked];
            }),
            args.output,
          ),
        );
      }),
    json: (profiles) => Object.keys(profiles),
    errors: {},
  }),
);

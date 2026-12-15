import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { resolveConfig } from "@/config/index.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

const masked = (key: string | undefined) =>
  key ? `${key.slice(0, 8)}...` : undefined;

export const configShowLeaf = toLeaf(
  authCommands.native()({
    command: "show",
    describe: "Show the loaded configuration.",
    examples: [
      ["$0 config show", "Show the active profile, API URL, and masked key"],
      ["$0 config show --profile staging", "Show a named profile"],
      ["$0 config show --output json", "JSON output"],
    ],
    prepare: (args) =>
      fromLegacy(() => resolveConfig(args.profile, args.apiKey, args.verbose)),
    program: (config) => Effect.succeed(config),
    render: (config, args) =>
      Effect.flatMap(Output, (output) =>
        output.log(
          formatKeyValue(
            [
              { key: "Profile", value: config.profile || "(env)" },
              { key: "API URL", value: config.apiUrl ?? "(default)" },
              {
                key: "API Key",
                value: masked(config.apiKey) ?? "(not set)",
              },
            ],
            args.output,
          ),
        ),
      ),
    json: ({ apiKey, ...rest }) =>
      apiKey ? { ...rest, apiKey: masked(apiKey) } : rest,
    errors: {},
  }),
);

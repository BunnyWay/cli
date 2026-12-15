import { authCommands } from "@/commands/auth/shared.ts";
import { saveKey } from "@/commands/config/save-key.ts";
import { positional, type Spec } from "@/core/cli-spec/spec.ts";
import { toLeaf } from "@/root/native.ts";

export const profileCreateLeaf = toLeaf(
  authCommands.nativeFlow<{ name: string }>()({
    command: "create <name>",
    aliases: ["add"],
    describe: "Create a configuration profile.",
    examples: [
      ["$0 config profile create staging", "Prompt for the API key"],
      [
        "$0 config profile create staging --api-key $BUNNYNET_API_KEY",
        "Skip the prompt",
      ],
    ],
    run: ({ name, apiKey }) => saveKey(name, apiKey),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      name: {
        ...positional.string("name", "Profile name"),
        required: true,
      } as Spec<string>,
    },
  },
);

import { authCommands } from "@/commands/auth/shared.ts";
import { toLeaf } from "@/root/native.ts";
import { saveKey } from "./save-key.ts";

export const configInitLeaf = toLeaf(
  authCommands.nativeFlow()({
    command: "init",
    describe: "Initialize configuration with an API key.",
    examples: [
      ["$0 config init", "Prompt for the API key"],
      ["$0 config init --api-key $BUNNYNET_API_KEY", "Skip the prompt"],
      [
        "$0 config init --profile staging --api-key $BUNNYNET_API_KEY",
        "Save the key to a named profile",
      ],
    ],
    run: ({ profile, apiKey }) => saveKey(profile, apiKey),
    json: (result) => result,
    errors: {},
  }),
);

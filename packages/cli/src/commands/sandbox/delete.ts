import { Progress } from "@bunny.net/effect-kit";
import { Sandbox } from "@bunny.net/sandbox";
import { Effect } from "effect";
import { deleteSandbox, getSandbox, resolveConfig } from "@/config/index.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { sandboxAuth } from "./resolve.ts";
import {
  forceFlag,
  fromSdk,
  nameArg,
  refuse,
  sandboxCommands,
} from "./shared.ts";

interface DeleteArgs {
  name: string;
  force?: boolean;
}

export const sandboxDeleteLeaf = toLeaf(
  sandboxCommands.nativeFlow<DeleteArgs>()({
    command: "delete <name>",
    aliases: ["rm"],
    describe: "Delete a sandbox and its MC app.",
    examples: [
      ["$0 sandbox delete my-sandbox", "Delete a sandbox"],
      ["$0 sandbox delete my-sandbox --force", "Delete without confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const { name } = args;
        const record = getSandbox(name);
        if (!record) return yield* refuse(`No sandbox named "${name}" found.`);
        if (!args.force && args.output !== "json") {
          const ok = yield* (yield* Prompt).gate({
            message: `Delete sandbox "${name}" (app ${record.app_id})?`,
          });
          if (!ok) {
            yield* output.info("Aborted.");
            return undefined;
          }
        }
        const config = yield* fromLegacy(() =>
          resolveConfig(args.profile, args.apiKey, args.verbose),
        );
        yield* Progress.step("Deleting sandbox...")(
          fromSdk(() =>
            Sandbox.fromHandle(
              {
                appId: record.app_id,
                name,
                agentToken: record.agent_token,
                sshHost: record.ssh_host ?? "",
              },
              sandboxAuth(config, args.verbose),
            ).delete(),
          ),
        );
        deleteSandbox(name);
        if (args.output !== "json")
          yield* output.log(`Sandbox "${name}" deleted.`);
        return { deleted: true, name };
      }),
    json: (result) => result ?? {},
    errors: {},
  }),
  {
    positionals: { name: nameArg },
    flags: { force: forceFlag("Skip confirmation prompt") },
  },
);

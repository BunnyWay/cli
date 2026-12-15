import { Effect } from "effect";
import { loadConfigFile } from "@/config/index.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { sandboxCommands } from "./shared.ts";

export const sandboxListLeaf = toLeaf(
  sandboxCommands.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List all sandboxes.",
    examples: [["$0 sandbox list", "List all sandboxes"]],
    prepare: () => Effect.void,
    program: () =>
      fromLegacy(() => Object.entries(loadConfigFile()?.sandboxes ?? {})),
    render: (sandboxes, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (sandboxes.length === 0)
          return yield* output.info(
            "No sandboxes found. Run: bunny sandbox create",
          );
        yield* output.log(
          formatTable(
            ["Name", "App ID", "SSH"],
            sandboxes.map(([name, s]) => [name, s.app_id, s.ssh_host ?? ""]),
            args.output,
          ),
        );
      }),
    // The stored records without the sandbox's SSH token.
    json: (sandboxes) =>
      Object.fromEntries(
        sandboxes.map(([name, { agent_token: _, ...record }]) => [
          name,
          record,
        ]),
      ),
    errors: {},
  }),
);

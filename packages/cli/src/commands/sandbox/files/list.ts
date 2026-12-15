import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import {
  connectSandbox,
  parseRemoteRef,
  type RemoteRef,
} from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  required,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

/** A bare sandbox name lists the workplace; `sandbox:path` lists that path. */
export function parseLsTarget(target: string): RemoteRef {
  return parseRemoteRef(target) ?? { sandbox: target, path: "." };
}

export const sandboxFilesListLeaf = toLeaf(
  sandboxCommands.native<{ target: string }>()({
    command: "list <target>",
    aliases: ["ls"],
    describe: "List files in a sandbox directory.",
    examples: [
      ["$0 sandbox files list my-sandbox", "List /workplace"],
      ["$0 sandbox files list my-sandbox:src", "List a directory"],
      ["$0 sandbox files list my-sandbox -o json", "List as JSON"],
    ],
    prepare: (args) =>
      fromLegacy(() => {
        const ref = parseLsTarget(args.target);
        return {
          ref,
          sandbox: connectSandbox(
            ref.sandbox,
            args.profile,
            args.apiKey,
            args.verbose,
          ),
        };
      }),
    program: ({ ref, sandbox }) =>
      Progress.step("Listing...")(
        fromSdk(async () => {
          try {
            const entries = await sandbox.listFiles(ref.path);
            // listFiles maps a missing directory to []; tell them apart for a clear error.
            if (entries.length === 0 && !(await sandbox.exists(ref.path)))
              throw new UserError(`No such directory in sandbox: ${ref.path}`);
            return entries;
          } finally {
            sandbox.disconnect();
          }
        }),
      ),
    render: (entries, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (entries.length === 0) return yield* output.info("Empty directory.");
        yield* output.log(
          formatTable(
            ["Name", "Type", "Size", "Mode"],
            entries.map((e) => [
              e.name,
              e.type,
              e.type === "file" ? formatBytes(e.size) : "",
              e.mode.toString(8).padStart(3, "0"),
            ]),
            args.output,
          ),
        );
      }),
    json: (entries) => entries,
    errors: {},
  }),
  {
    positionals: {
      target: required(
        positional.string(
          "target",
          "Sandbox name, or <sandbox>:<path> for a specific directory",
        ),
      ),
    },
  },
);

import { list } from "@/core/cli-spec/spec.ts";
import { shellQuoteIfNeeded } from "@/core/shell.ts";
import { toLeaf } from "@/root/native.ts";
import { refuse, sandboxCommands } from "./shared.ts";

/** Replays what the user typed against the new command path. */
export function rewriteCpCommand(args: readonly string[]): string {
  return `bunny sandbox files cp ${args.map(shellQuoteIfNeeded).join(" ")}`.trimEnd();
}

/** The old `bunny sandbox cp` path, kept so a stray `cp` says where it went. */
export const sandboxCpMovedLeaf = toLeaf(
  sandboxCommands.nativeFlow<{ args?: ReadonlyArray<string> }>()({
    command: "cp [args..]",
    describe: "Moved to `bunny sandbox files cp`.",
    run: ({ args }) =>
      refuse(
        "`bunny sandbox cp` has moved to `bunny sandbox files cp`.",
        `Run: ${rewriteCpCommand(args ?? [])}`,
      ),
    json: () => ({}),
    errors: {},
  }),
  {
    hidden: true,
    positionals: { args: list.positional("args", "Arguments") },
  },
);

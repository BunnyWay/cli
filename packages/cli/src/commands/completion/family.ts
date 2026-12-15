import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import { completions, formatCandidates } from "./complete.ts";
import { completionScript, SHELLS, shellFor } from "./script.ts";

const text = (leaf: NativeLeaf): NativeLeaf => ({
  ...leaf,
  // A script or a word list is never a JSON document.
  run: (path, args, globals) =>
    leaf.run(path, args, { ...globals, output: "text" }),
});

/** `bunny completion`: print the shell's completion script. */
export const completionLeaf = text(
  toLeaf(
    authCommands.nativeFlow<{ shell?: string }>()({
      command: "completion [shell]",
      describe: "Generate shell completion script",
      examples: [
        ["$0 completion >> ~/.zshrc", "Enable completions in zsh"],
        ["$0 completion bash >> ~/.bashrc", "Enable completions in bash"],
        [
          "$0 completion fish > ~/.config/fish/completions/bunny.fish",
          "Enable completions in fish",
        ],
      ],
      run: ({ shell }) =>
        Effect.flatMap(Output, (output) =>
          output.log(completionScript(shellFor(shell)).trimEnd()),
        ),
      json: () => undefined,
      errors: {},
    }),
    {
      positionals: {
        shell: {
          ...positional.string(
            "shell",
            "Shell to generate for (defaults to $SHELL)",
          ),
          choices: SHELLS,
        },
      },
    },
  ),
);

/** `bunny __complete -- <words>`: the words that may follow, for the completion scripts. */
export const completeLeaf = text(
  toLeaf(
    authCommands.nativeFlow<{ shell?: string; "--"?: ReadonlyArray<string> }>()(
      {
        command: "__complete [words..]",
        describe: "Print the words that may follow, for shell completion.",
        run: (args) =>
          Effect.gen(function* () {
            const found = yield* Effect.promise(() =>
              completions(args["--"] ?? []),
            );
            const lines = formatCandidates(found, args.shell ?? "bash");
            if (lines) yield* (yield* Output).log(lines);
          }),
        json: () => undefined,
        errors: {},
      },
    ),
    {
      hidden: true,
      flags: { shell: flag.string("shell", "The shell asking") },
    },
  ),
);

import { basename } from "node:path";

const SHELL_HINTS: Record<string, string> = {
  zsh: "Tip: enable shell completions with: `bunny completion >> ~/.zshrc`.",
  bash: "Tip: enable shell completions with: `bunny completion >> ~/.bashrc`.",
  // Fish lazy-loads completion files from this directory. Alternative would be: appending it to ~/.config/fish/config.fish.
  fish: "Tip: enable fish completions with: `mkdir -p ~/.config/fish/completions && bunny completion > ~/.config/fish/completions/bunny.fish`.",
};

/** The one-line completion tip for the given `$SHELL` value; `undefined` when the shell is unknown. */
export function completionHint(shell: string): string | undefined {
  return SHELL_HINTS[basename(shell)];
}

/** Passive one-line completion hint shown after `bunny login`; nothing under `--output json` or for unknown shells. */
export function shellCompletionHint(
  output?: string,
  shell: string | undefined = process.env.SHELL,
): string | undefined {
  if (output === "json" || !shell) return undefined;
  return completionHint(shell);
}

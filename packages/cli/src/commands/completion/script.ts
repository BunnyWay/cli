import { basename } from "node:path";

export const SHELLS = ["bash", "zsh", "fish"] as const;
export type Shell = (typeof SHELLS)[number];

/** The shell a script is for: the one named, else the login shell, else bash. */
export const shellFor = (
  named: string | undefined,
  login: string | undefined = process.env.SHELL,
): Shell => {
  const shell = named ?? basename(login ?? "");
  return (SHELLS as ReadonlyArray<string>).includes(shell)
    ? (shell as Shell)
    : "bash";
};

const BASH = `###-begin-bunny-completions-###
_bunny_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local words=("\${COMP_WORDS[@]:1:COMP_CWORD-1}")
  local IFS=$'\\n'
  COMPREPLY=( $(compgen -W "$(bunny __complete --shell bash -- "\${words[@]}" 2>/dev/null)" -- "$cur") )
}
complete -o default -F _bunny_completions bunny
###-end-bunny-completions-###
`;

const ZSH = `#compdef bunny
###-begin-bunny-completions-###
_bunny_completions() {
  local -a candidates
  candidates=("\${(@f)$(bunny __complete --shell zsh -- "\${(@)words[2,CURRENT-1]}" 2>/dev/null)}")
  _describe 'bunny' candidates
}
compdef _bunny_completions bunny
###-end-bunny-completions-###
`;

const FISH = `complete -c bunny -f -a '(bunny __complete --shell fish -- (commandline -opc)[2..-1])'
`;

/** The completion script for one shell; it asks \`bunny __complete\` for the words. */
export const completionScript = (shell: Shell): string =>
  shell === "zsh" ? ZSH : shell === "fish" ? FISH : BASH;

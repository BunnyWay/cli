import { flag, positional } from "@/core/cli-spec/spec.ts";

/**
 * The flags of a command that acts on one Edge Script, defined once.
 * Nothing here reads a script: that is `select-script.ts`.
 */

export const ARG_ID_DESCRIPTION =
  "Edge Script ID (uses linked script if omitted)";
export const ARG_LINK_DESCRIPTION =
  "Link the directory to the picked script (use --no-link to skip the prompt)";

/** Args read from {@link SELECTOR_POSITIONALS} or {@link SELECTOR_ID_FLAG}, and {@link LINK_FLAG}. Extend a command's args with this. */
export interface ScriptSelectorArgs {
  id?: number;
  link?: boolean;
}

/** The optional `[id]` positional; pair it with `[id]` in the command string, e.g. `show [id]`. */
export const SELECTOR_POSITIONALS = {
  id: positional.number("id", ARG_ID_DESCRIPTION),
};

/** The script ID as `--id`, for commands whose positionals are their own (e.g. `env set [name] [value]`). */
export const SELECTOR_ID_FLAG = {
  id: flag.number("id", ARG_ID_DESCRIPTION),
};

/** `--link`, offered after a script was picked. */
export const LINK_FLAG = {
  link: flag.boolean("link", ARG_LINK_DESCRIPTION),
};

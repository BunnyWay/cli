import type { Argv } from "yargs";

/**
 * The flags of a command that acts on one Edge Script, defined once.
 * Nothing here reads a script: that is `select-script.ts`.
 */

const ARG_ID_DESCRIPTION =
  "Edge Script ID (default: scripts.id of bunny.jsonc, else the linked script)";
const ARG_LINK_DESCRIPTION =
  "Remember the picked script: as scripts.id when bunny.jsonc has a scripts section, else as a link (--no-link: do not ask)";

/** Args contributed by {@link scriptSelectorBuilder}. Extend a command's args with this. */
export interface ScriptSelectorArgs {
  id?: number;
  link?: boolean;
}

/**
 * Shared yargs fragment for commands that act on a single Edge Script: the
 * optional `[id]` positional and the `--link` flag. Chainable, so a command
 * can add its own options afterwards.
 *
 * Pair it with the `[id]` positional in the command string, e.g.
 * `command: "show [id]"`.
 */
export function scriptSelectorBuilder<T>(
  yargs: Argv<T>,
): Argv<T & ScriptSelectorArgs> {
  return yargs
    .positional("id", { type: "number", describe: ARG_ID_DESCRIPTION })
    .option("link", {
      type: "boolean",
      describe: ARG_LINK_DESCRIPTION,
    }) as Argv<T & ScriptSelectorArgs>;
}

/**
 * Like {@link scriptSelectorBuilder}, but exposes the script ID as an `--id`
 * option instead of a positional — for commands that already use positionals
 * for their own arguments (e.g. `env set [name] [value]`).
 */
export function scriptIdOptionBuilder<T>(
  yargs: Argv<T>,
): Argv<T & ScriptSelectorArgs> {
  return yargs
    .option("id", { type: "number", describe: ARG_ID_DESCRIPTION })
    .option("link", {
      type: "boolean",
      describe: ARG_LINK_DESCRIPTION,
    }) as Argv<T & ScriptSelectorArgs>;
}

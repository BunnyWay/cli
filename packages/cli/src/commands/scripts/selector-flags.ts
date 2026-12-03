import type { Argv } from "yargs";

/**
 * The flags of a command that acts on one Edge Script, defined once for
 * the commands on both stacks. Nothing here reads a script: that is
 * `select-script.ts` on Effect and `interactive.ts` on the old stack.
 */

const ARG_ID_DESCRIPTION = "Edge Script ID (uses linked script if omitted)";
const ARG_LINK_DESCRIPTION =
  "Link the directory to the picked script (use --no-link to skip the prompt)";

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

import type { Argv } from "yargs";
import type { TextFlag } from "./text-flag.ts";

/**
 * The flags of a command that acts on one Edge Script, defined once, and
 * `--config`, which every command that reads or writes the project's file
 * takes. Nothing here reads a script (that is `select-script.ts`) or the
 * flag (that is `config-flag.ts`).
 */

const ARG_ID_DESCRIPTION =
  "Edge Script ID (default: scripts.id of bunny.jsonc, else the linked script)";
const ARG_LINK_DESCRIPTION =
  "Remember the picked script as scripts.id in bunny.jsonc (--no-link: do not ask)";

const ARG_CONFIG = "config";
const ARG_CONFIG_DESCRIPTIONS = {
  use: "Use this configuration file instead of the nearest bunny.jsonc (a path from the working directory)",
  record:
    "Record the script in this configuration file instead of the working directory's bunny.jsonc (a path from the working directory)",
} as const;

/** Args contributed by {@link configOption}. */
export interface ConfigArgs {
  /** What the parser hands over: text, `false` for `--no-config`, or a list when the flag was given twice. */
  config?: TextFlag;
}

/**
 * `--config <path>` (`-c`): the configuration file a run reads or writes
 * in place of the nearest `bunny.jsonc`. `use` for a command that reads
 * it, `record` for one that records a script in it (`create`, `link`).
 */
export function configOption<T>(
  yargs: Argv<T>,
  describe: keyof typeof ARG_CONFIG_DESCRIPTIONS,
): Argv<T & ConfigArgs> {
  return yargs.option(ARG_CONFIG, {
    type: "string",
    alias: "c",
    requiresArg: true,
    describe: ARG_CONFIG_DESCRIPTIONS[describe],
  });
}

/** Args contributed by {@link scriptSelectorBuilder}. Extend a command's args with this. */
export interface ScriptSelectorArgs extends ConfigArgs {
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
  return configOption(
    yargs
      .positional("id", { type: "number", describe: ARG_ID_DESCRIPTION })
      .option("link", {
        type: "boolean",
        describe: ARG_LINK_DESCRIPTION,
      }),
    "use",
  ) as Argv<T & ScriptSelectorArgs>;
}

/**
 * Like {@link scriptSelectorBuilder}, but exposes the script ID as an `--id`
 * option instead of a positional — for commands that already use positionals
 * for their own arguments (e.g. `env set [name] [value]`).
 */
export function scriptIdOptionBuilder<T>(
  yargs: Argv<T>,
): Argv<T & ScriptSelectorArgs> {
  return configOption(
    yargs
      .option("id", { type: "number", describe: ARG_ID_DESCRIPTION })
      .option("link", {
        type: "boolean",
        describe: ARG_LINK_DESCRIPTION,
      }),
    "use",
  ) as Argv<T & ScriptSelectorArgs>;
}

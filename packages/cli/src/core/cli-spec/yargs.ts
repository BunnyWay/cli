import type { Argv } from "yargs";
import type { Specs } from "./spec.ts";

/** The yargs builder for a spec, while a command is still mounted on yargs too. */
export const yargsBuilder =
  (specs: Specs) =>
  (yargs: Argv): Argv => {
    let y = yargs;
    for (const [key, spec] of Object.entries(specs.positionals)) {
      y = y.positional(key, { type: spec.type, describe: spec.describe });
    }
    for (const [key, spec] of Object.entries(specs.flags)) {
      y = y.option(key, {
        type: spec.type,
        describe: spec.describe,
        ...(spec.names[1] === undefined ? {} : { alias: spec.names[1] }),
        ...(spec.choices === undefined ? {} : { choices: [...spec.choices] }),
        ...(spec.default === undefined ? {} : { default: spec.default }),
      });
    }
    return y;
  };

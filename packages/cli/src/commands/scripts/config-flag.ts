import { dirname, relative, resolve, sep } from "node:path";
import { ProjectConfig, type Same } from "@bunny.net/effect-kit";
import { Data, Effect, Option } from "effect";
import { printablePath } from "./project-config.ts";
import type { IdArgument } from "./project-script.ts";
import { type FlagGivenTwice, type TextFlag, textFlag } from "./text-flag.ts";

/**
 * `--config <path>` (`-c`): the configuration file a run of `bunny scripts`
 * reads in place of the nearest `bunny.jsonc`, whatever its name. The
 * family's layer reads the flag once, resolves it once against the working
 * directory, and binds `ProjectConfig` to that absolute path; nothing reads
 * the flag again. A remedy that names a command learns the path from
 * `boundConfig` and builds the command with `rerun` or `configSuffix`.
 */

/** Why the text given to `--config` cannot name a file, found out before anything else is looked at. */
export class ScriptsConfigFlagRefused extends Data.TaggedError(
  "ScriptsConfigFlagRefused",
)<{
  /** The text as it was given. */
  readonly given: string;
  readonly why: "empty" | "separator";
}> {}

/** The file given to `--config` is not there, or is a directory (through a symbolic link too). Nothing was sent. */
export class ScriptsConfigNotAFile extends Data.TaggedError(
  "ScriptsConfigNotAFile",
)<{
  /** The file, relative to the working directory. */
  readonly path: string;
  readonly found: "nothing" | "directory";
}> {}

/** The file given to `--config` has no `scripts` section, and no id was given: no link is read in its place. */
export class ConfigNamesNoScript extends Data.TaggedError(
  "ConfigNamesNoScript",
)<{
  /** The file, relative to the working directory. */
  readonly path: string;
  readonly argument: IdArgument;
  /** The file given to `--config`, relative to the working directory: what the remedy passes on. */
  readonly config: Option.Option<string>;
}> {}

/** Whether a value is what the parser hands over for a flag that takes text. */
export const isTextFlag = (value: unknown): value is TextFlag =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (Array.isArray(value) &&
    value.every(
      (item) => typeof item === "string" || typeof item === "boolean",
    ));
// The predicate is written by hand, so the compiler checks neither side. This line holds `TextFlag` to a copy, written by hand, of what the body accepts: a change of `TextFlag` fails to compile here, and the copy and the body are kept the same by reading (a body that takes more is held by the `isTextFlag` row's refusals).
true satisfies Same<
  TextFlag,
  string | boolean | ReadonlyArray<string | boolean>
>;

/** Whether a path ends in a separator, so that it cannot name a file: `/`, or the system's own (`\` on Windows). */
export const endsInSeparator = (path: string, separator: string = sep) =>
  path.endsWith("/") || path.endsWith(separator);

/**
 * The file `--config` names, as an absolute path resolved once against the
 * working directory; none when the flag is absent or negated
 * (`--no-config`). Given twice is `FlagGivenTwice`; an empty text, or one
 * that ends in a separator, is refused. Anything the parser could not
 * have handed over is a defect.
 */
export const projectConfigFlag = (
  args: object,
): Effect.Effect<
  Option.Option<string>,
  ScriptsConfigFlagRefused | FlagGivenTwice
> => {
  const given = "config" in args ? args.config : undefined;
  if (given !== undefined && !isTextFlag(given)) {
    return Effect.dieMessage(
      "--config arrived as something the parser does not hand over.",
    );
  }
  return Effect.flatMap(
    textFlag("config", given),
    (text): Effect.Effect<Option.Option<string>, ScriptsConfigFlagRefused> => {
      if (Option.isNone(text)) return Effect.succeed(Option.none());
      if (text.value === "") {
        return Effect.fail(
          new ScriptsConfigFlagRefused({ given: text.value, why: "empty" }),
        );
      }
      if (endsInSeparator(text.value)) {
        return Effect.fail(
          new ScriptsConfigFlagRefused({
            given: text.value,
            why: "separator",
          }),
        );
      }
      return Effect.succeed(Option.some(resolve(process.cwd(), text.value)));
    },
  );
};

/** What a path may hold to be put into a command as it is. */
const SHELL_SAFE = /^[A-Za-z0-9._/@+-]+$/;

/** Text in single quotes for a POSIX shell, each `'` written `'\''`: nothing in it is expanded. */
const singleQuoted = (text: string): string =>
  `'${text.replaceAll("'", "'\\''")}'`;

/**
 * A path as it is put into a command to run, for a POSIX shell: `./`
 * before a relative path that starts with `-`, so that it is not read as a
 * flag; as it is when it holds only `[A-Za-z0-9._/@+-]`; in single quotes
 * otherwise, each `'` written `'\''`.
 *
 * A path holding a character that is not seen is printed escaped, as
 * `printablePath` writes it, and that escaped form is put in single quotes
 * too: it shows which file was meant, and pasted it is inert, since nothing
 * inside single quotes is expanded. It names no file as printed, so the
 * pasted command stops on a file that is not there.
 */
export const shellPath = (path: string): string => {
  const printed = printablePath(path);
  if (printed !== path) return singleQuoted(printed);
  const named = path.startsWith("-") ? `./${path}` : path;
  return SHELL_SAFE.test(named) ? named : singleQuoted(named);
};

/** ` --config <path>` for a file given to `--config`, as a command's suffix; nothing otherwise. */
export const configSuffix = (config: Option.Option<string>): string =>
  Option.match(config, {
    onNone: () => "",
    onSome: (path) => ` --config ${shellPath(path)}`,
  });

/** `bunny scripts <command>`, with ` --config <path>` when the run was given a file. Bare: each caller adds its own backticks, or none. */
export const rerun = (command: string, config: Option.Option<string>): string =>
  `bunny scripts ${command}${configSuffix(config)}`;

/** The directory a file given to `--config` is in, as a sentence names it: `this directory`, or its path from the working directory. */
export const whereFrom = (path: string): string => {
  const directory = dirname(path);
  return directory === "." ? "this directory" : printablePath(directory);
};

/** The file the run was given, relative to the working directory; none when the run was not given one. */
export const boundConfig: Effect.Effect<
  Option.Option<string>,
  never,
  ProjectConfig
> = Effect.gen(function* () {
  const config = yield* ProjectConfig;
  const run = yield* config.runFile();
  if (!run.given) return Option.none();
  return Option.some(relative(yield* config.directory(), run.path));
});

/** A path given to `--config`, or the bare name of the working directory's file, as a sentence names it. */
export const shownConfig = (config: Option.Option<string>, unbound: string) =>
  Option.match(config, { onNone: () => unbound, onSome: printablePath });

const NEAREST = "leave it out to use the nearest bunny.jsonc";

/** How the failures of `--config` read, for the family's table. */
export const configFlagErrors = {
  ScriptsConfigFlagRefused: (failure: ScriptsConfigFlagRefused) =>
    failure.why === "empty"
      ? {
          message: "--config takes the path of a configuration file.",
          hint: `Pass --config <path>, or ${NEAREST}.`,
        }
      : {
          message: `--config ${printablePath(failure.given)} ends in a separator, so it cannot name a file.`,
          hint: `Pass the path of a file, such as ${printablePath(`${failure.given}bunny.jsonc`)}.`,
        },
  ScriptsConfigNotAFile: (failure: ScriptsConfigNotAFile) =>
    failure.found === "nothing"
      ? {
          message: `${printablePath(failure.path)} does not exist.`,
          hint: `Check the path given to --config, or ${NEAREST}.`,
        }
      : {
          message: `${printablePath(failure.path)} is a directory, not a configuration file.`,
          hint: "Pass the path of a file to --config.",
        },
  ConfigNamesNoScript: (failure: ConfigNamesNoScript) => ({
    message: `${printablePath(failure.path)} names no script.`,
    hint: `Run \`${rerun("link", failure.config)}\`, or ${
      failure.argument === "positional" ? "pass an id" : "pass --id"
    }; \`bunny scripts list\` shows the ids.`,
  }),
};

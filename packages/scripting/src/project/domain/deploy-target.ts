import { Brand, Either, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import { isInvisible } from "./invisible.ts";

/** A path to the built file, as a project's configuration may name it: relative, inside the project, the same on every machine. */
export type MainFile = string & Brand.Brand<"MainFile">;
const MainFile = Brand.nominal<MainFile>();

/** Why a configuration's `main` is not a path it may name. A reason, not a sentence: the command words it. */
export type MainFileRefusal =
  | "empty"
  | "invisible-character"
  | "backslash"
  | "absolute"
  | "drive"
  | "parent"
  | "directory"
  | "trailing-dot-or-space";

/**
 * The built file a configuration names, or why it may not name it.
 *
 * The rule is on the text, with no path arithmetic, so that it decides the
 * same on every machine:
 * - a character that is not seen is refused anywhere (`isInvisible`): the path is printed;
 * - a backslash is refused anywhere, since it is a separator on one system and part of a name on another;
 * - a leading `/` and a drive (`C:`) are refused: the path is relative to the configuration;
 * - a `..` segment is refused wherever it is, `a/../b` too;
 * - a path that names a directory is refused (`.`, `./`, a trailing `/`);
 * - a segment that ends with a dot or a space is refused: Windows drops them, so `".. "` would be `..` there;
 * - a leading `./`, a `.` segment and a doubled `/` inside the path are accepted, as is a name that starts with a dot.
 *
 * It says nothing about what is read: a symbolic link at that path is followed.
 */
export const mainFileFrom = (
  text: string,
): Either.Either<MainFile, MainFileRefusal> => {
  if (text === "") return Either.left("empty");
  if ([...text].some(isInvisible)) return Either.left("invisible-character");
  if (text.includes("\\")) return Either.left("backslash");
  if (text.startsWith("/")) return Either.left("absolute");
  if (/^[A-Za-z]:/.test(text)) return Either.left("drive");
  const segments = text.split("/");
  if (segments.includes("..")) return Either.left("parent");
  const names = segments.filter((segment) => segment !== "" && segment !== ".");
  if (text.endsWith("/") || names.length === 0 || segments.at(-1) === ".") {
    return Either.left("directory");
  }
  if (names.some((name) => name.endsWith(".") || name.endsWith(" "))) {
    return Either.left("trailing-dot-or-space");
  }
  return Either.right(MainFile(text));
};

/** What a project's configuration says about its script, in the model's own values. */
export interface ScriptsConfiguration {
  readonly id: Option.Option<ScriptId>;
  readonly main: Option.Option<MainFile>;
}

/**
 * Where a deploy takes its script and its file from, and in which of its
 * two modes it runs. The mode is said here and nowhere else: a caller
 * switches on it, and does not look again at whether a configuration was
 * found.
 *
 * - `link`: the project has no configuration. The script is the argument
 *   or the link's, and the file must be an argument. `link` for the script
 *   is an answer, not a read: whether the directory is linked is known only
 *   once the link file is looked for.
 * - `configuration`: the project has one, carried here as it was given, so
 *   that a caller that knows more of it (where its file is) has that too.
 *   Nothing of the link is read: a script named by neither the argument nor
 *   the configuration is missing.
 */
export type DeployTarget<Configuration extends ScriptsConfiguration> =
  | {
      readonly mode: "link";
      readonly script:
        | { readonly from: "argument"; readonly id: ScriptId }
        | { readonly from: "link" };
      readonly file:
        | { readonly from: "argument"; readonly path: string }
        | { readonly from: "missing" };
    }
  | {
      readonly mode: "configuration";
      readonly configuration: Configuration;
      readonly script:
        | { readonly from: "argument"; readonly id: ScriptId }
        | { readonly from: "configuration"; readonly id: ScriptId }
        | { readonly from: "missing" };
      readonly file:
        | { readonly from: "argument"; readonly path: string }
        | { readonly from: "main"; readonly main: MainFile }
        | { readonly from: "missing" };
    };

/**
 * The rule of `deploy`'s two modes. A project with a configuration is
 * deployed from it alone, an argument winning over each of its keys; one
 * without is deployed from the link, and needs its file as an argument.
 */
export const deployTarget = <
  Configuration extends ScriptsConfiguration,
>(given: {
  readonly id: Option.Option<ScriptId>;
  readonly file: Option.Option<string>;
  readonly configuration: Option.Option<Configuration>;
}): DeployTarget<Configuration> => {
  const typed = Option.map(
    given.file,
    (path) => ({ from: "argument", path }) as const,
  );
  const missing = { from: "missing" } as const;
  return Option.match(given.configuration, {
    onNone: (): DeployTarget<Configuration> => ({
      mode: "link",
      script: Option.match(given.id, {
        onSome: (id) => ({ from: "argument", id }) as const,
        onNone: () => ({ from: "link" }) as const,
      }),
      file: Option.getOrElse(typed, () => missing),
    }),
    onSome: (configuration): DeployTarget<Configuration> => ({
      mode: "configuration",
      configuration,
      script: Option.match(given.id, {
        onSome: (id) => ({ from: "argument", id }) as const,
        onNone: () =>
          Option.match(configuration.id, {
            onSome: (id) => ({ from: "configuration", id }) as const,
            onNone: () => missing,
          }),
      }),
      file: Option.getOrElse(typed, () =>
        Option.match(configuration.main, {
          onSome: (main) => ({ from: "main", main }) as const,
          onNone: () => missing,
        }),
      ),
    }),
  });
};

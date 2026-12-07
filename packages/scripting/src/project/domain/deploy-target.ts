import { Brand, Either, Option } from "effect";
import type { CreatableKind, ScriptId } from "../../script/domain/script.ts";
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

/**
 * The name a project's configuration gives the script to create when it
 * names none by id. A value of the configuration, like `MainFile`: it is
 * not the name of the script an `id` names, and nothing compares the two.
 */
export type ConfiguredName = string & Brand.Brand<"ConfiguredName">;
const ConfiguredName = Brand.nominal<ConfiguredName>();

/** Why a configuration's `name` is not one a script may be created under. A reason, not a sentence. */
export type ConfiguredNameRefusal = "empty" | "invisible-character";

/**
 * The name to create a script under, or why it may not be one. Refused: no
 * characters at all, and a character that is not seen (`isInvisible`),
 * since the name is printed and sent. What else a name may hold, its
 * length included, is the API's to say.
 */
export const configuredNameFrom = (
  text: string,
): Either.Either<ConfiguredName, ConfiguredNameRefusal> => {
  if (text === "") return Either.left("empty");
  if ([...text].some(isInvisible)) return Either.left("invisible-character");
  return Either.right(ConfiguredName(text));
};

/** The kind of script a configuration creates when it does not say. */
export const DEFAULT_CREATED_KIND: CreatableKind = "standalone";

/** What a project's configuration says about its script, in the model's own values. */
export interface ScriptsConfiguration {
  readonly id: Option.Option<ScriptId>;
  /** The name a script is created under when there is no `id`. */
  readonly name: Option.Option<ConfiguredName>;
  /** The kind of that script, as written: none when the configuration does not say. */
  readonly kind: Option.Option<CreatableKind>;
  readonly main: Option.Option<MainFile>;
}

/** The script a configuration names to create when it names none by id: its name, and its kind, the default when it does not say. */
export interface ScriptCreation {
  readonly name: ConfiguredName;
  readonly kind: CreatableKind;
}

/**
 * Which script a command means, and in which of the family's two modes it
 * runs. The mode is said here and nowhere else: a caller switches on it,
 * and does not look again at whether a configuration was found.
 *
 * - `link`: the project has no configuration. The script is the argument
 *   or the link's. `link` is an answer, not a read: whether the directory
 *   is linked is known only once the link file is looked for.
 * - `configuration`: the project has one, carried here as it was given, so
 *   that a caller that knows more of it (where its file is) has that too.
 *   The script is the argument, else the configuration's `id`, else
 *   `unnamed`: the configuration names none. What an `unnamed` project's
 *   script is, is not said here, since it takes a read: a link beside the
 *   configuration's file, else nothing. `creation` is what the
 *   configuration names to create, for the one command that creates.
 */
export type ScriptTarget<Configuration extends ScriptsConfiguration> =
  | {
      readonly mode: "link";
      readonly script:
        | { readonly from: "argument"; readonly id: ScriptId }
        | { readonly from: "link" };
    }
  | {
      readonly mode: "configuration";
      readonly configuration: Configuration;
      readonly script:
        | { readonly from: "argument"; readonly id: ScriptId }
        | { readonly from: "configuration"; readonly id: ScriptId }
        | {
            readonly from: "unnamed";
            readonly creation: Option.Option<ScriptCreation>;
          };
    };

/** The rule of the family's two modes, for the script: an argument wins over a configuration's `id`, and a project without a configuration is the link's. */
export const scriptTarget = <
  Configuration extends ScriptsConfiguration,
>(given: {
  readonly id: Option.Option<ScriptId>;
  readonly configuration: Option.Option<Configuration>;
}): ScriptTarget<Configuration> =>
  Option.match(given.configuration, {
    onNone: (): ScriptTarget<Configuration> => ({
      mode: "link",
      script: Option.match(given.id, {
        onSome: (id) => ({ from: "argument", id }) as const,
        onNone: () => ({ from: "link" }) as const,
      }),
    }),
    onSome: (configuration): ScriptTarget<Configuration> => ({
      mode: "configuration",
      configuration,
      script: Option.match(given.id, {
        onSome: (id) => ({ from: "argument", id }) as const,
        onNone: () =>
          Option.match(configuration.id, {
            onSome: (id) => ({ from: "configuration", id }) as const,
            onNone: () =>
              ({
                from: "unnamed",
                creation: Option.map(configuration.name, (name) => ({
                  name,
                  kind: Option.getOrElse(
                    configuration.kind,
                    () => DEFAULT_CREATED_KIND,
                  ),
                })),
              }) as const,
          }),
      }),
    }),
  });

/** Where a deploy takes its file from. */
export type FileTarget =
  | { readonly from: "argument"; readonly path: string }
  | { readonly from: "main"; readonly main: MainFile }
  | { readonly from: "missing" };

/** The rule for a deploy's file: the argument, else the configuration's `main`. A project without a configuration needs it as an argument. */
export const fileTarget = (given: {
  readonly file: Option.Option<string>;
  readonly configuration: Option.Option<ScriptsConfiguration>;
}): FileTarget =>
  Option.match(given.file, {
    onSome: (path) => ({ from: "argument", path }) as const,
    onNone: () =>
      Option.match(
        Option.flatMap(given.configuration, ({ main }) => main),
        {
          onSome: (main) => ({ from: "main", main }) as const,
          onNone: () => ({ from: "missing" }) as const,
        },
      ),
  });

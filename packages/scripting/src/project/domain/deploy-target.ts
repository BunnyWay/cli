import { Array as Arr, Brand, Either, Option } from "effect";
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
 * not the name of the script an `id` names. `create` writes it with the
 * script it makes, and `link` with the script it records (its name on
 * bunny.net, when this rule takes it); each says so when a section keeps a
 * name that is not the script's. Nothing else compares the two.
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
 * Whether a link file (`.bunny/script.json`) counts for a run: `counted`
 * when the run found its configuration, `ignored` when it was given a file,
 * which is then the only file of the project read.
 */
export type Links = "counted" | "ignored";

/**
 * Which script a command means, and in which of the family's two modes it
 * runs. The mode is said here and nowhere else: a caller switches on it,
 * and does not look again at whether a configuration was found.
 *
 * - `link`: the project has no configuration. The script is the argument
 *   or the link's. `link` is an answer, not a read: whether the directory
 *   is linked is known only once the link file is looked for. With links
 *   ignored there is no link to look for, and the script is the argument
 *   or `none`.
 * - `configuration`: the project has one, carried here as it was given, so
 *   that a caller that knows more of it (where its file is) has that too.
 *   The script is the argument, else the configuration's `id`, else
 *   `unnamed`: the configuration names none. What an `unnamed` project's
 *   script is, is not said here, since it takes a read: a link beside the
 *   configuration's file when `links` are counted, else nothing. `creation`
 *   is what the
 *   configuration names to create: `deploy --force` creates from it.
 *   `create` does not ask this function: it has a rule of its own
 *   (`creationRecord`), which takes the section's name and kind as the
 *   defaults of its arguments and records the new script in a section
 *   that names none.
 */
export type ScriptTarget<Configuration extends ScriptsConfiguration> =
  | {
      readonly mode: "link";
      readonly script:
        | { readonly from: "argument"; readonly id: ScriptId }
        | { readonly from: "link" }
        | { readonly from: "none" };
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
            /** Whether a link beside the configuration's file is looked at. */
            readonly links: Links;
          };
    };

/** The rule of the family's two modes, for the script: an argument wins over a configuration's `id`, and a project without a configuration is the link's, when links count. */
export const scriptTarget = <
  Configuration extends ScriptsConfiguration,
>(given: {
  readonly id: Option.Option<ScriptId>;
  readonly configuration: Option.Option<Configuration>;
  readonly links: Links;
}): ScriptTarget<Configuration> =>
  Option.match(given.configuration, {
    onNone: (): ScriptTarget<Configuration> => ({
      mode: "link",
      script: Option.match(given.id, {
        onSome: (id) => ({ from: "argument", id }) as const,
        // A declared answer, so a third kind of `Links` does not compile here.
        onNone: (): { readonly from: "link" } | { readonly from: "none" } => {
          switch (given.links) {
            case "counted":
              return { from: "link" };
            case "ignored":
              return { from: "none" };
          }
        },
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
                links: given.links,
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

/**
 * The zone a deploy sets up for a script it created in the same run, once
 * the creation has answered: the script's linked zone, or the end of the
 * assets for a script that has none.
 */
export type LinkedTarget<Zone> =
  | { readonly kind: "linked"; readonly zone: Zone }
  /** The new script has no linked zone and the file lists none: its assets are not deployed, and that is said. */
  | { readonly kind: "no-linked-zone" };

/** What is said, once the creation has answered, of a linked zone the file does not take. */
export type LinkedLeft<Zone> =
  /** The script has a linked zone, and the list has entries: it is left alone, and a line says so. */
  | { readonly kind: "left-alone"; readonly zone: Zone }
  /** The script has no linked zone: nothing is said. */
  | { readonly kind: "nothing" };

/**
 * The pull zones a run sets up for its assets, and what it has to prepare
 * for them before anything is created.
 *
 * - `not-deployed`: the run deploys no assets. Nothing is prepared and
 *   nothing set up.
 * - `derived`: the script exists and the file lists no zone. One zone is
 *   created under the name derived from the script's, and recorded as the
 *   list's only entry: that recording is prepared.
 * - `listed`: the file lists zones. Those are the targets, in the file's
 *   order: an entry with an id is set up, an entry without one is a zone
 *   to create, and the recording of its id is prepared.
 * - `linked`: the run creates the script and the file lists no zone. The
 *   one target is the zone the creation answers, and nothing is prepared
 *   here (its recording is `LinkedInFile`'s). `after` says what it is once
 *   the creation has answered.
 *
 * `assets` is what the caller handed in as its assets, carried to every
 * answer that deploys them.
 */
export type AssetsZones<Assets, Entry> =
  | { readonly kind: "not-deployed" }
  | { readonly kind: "derived"; readonly assets: Assets }
  | {
      readonly kind: "listed";
      readonly assets: Assets;
      readonly entries: Arr.NonEmptyReadonlyArray<Entry>;
    }
  | {
      readonly kind: "linked";
      readonly assets: Assets;
      readonly after: <Zone>(linked: Option.Option<Zone>) => LinkedTarget<Zone>;
    };

/**
 * What becomes, in the file, of the linked zone of a script the run
 * creates.
 *
 * - `no-creation`: the run creates no script.
 * - `record`: the file lists no zone. The linked zone is recorded as its
 *   only entry once the id is written (`recordCreation`): that recording
 *   is prepared before the creation, and its failure kept.
 * - `leave`: the file's list has entries. Those are the script's zones:
 *   nothing is prepared, nothing appended, and `after` says what is said
 *   of the linked zone once the creation has answered.
 */
export type LinkedInFile =
  | { readonly kind: "no-creation" }
  | { readonly kind: "record" }
  | {
      readonly kind: "leave";
      readonly after: <Zone>(linked: Option.Option<Zone>) => LinkedLeft<Zone>;
    };

/** Which pull zones a run sets up, and what becomes of a new script's linked zone. */
export interface ZonesOfRun<Assets, Entry> {
  readonly assets: AssetsZones<Assets, Entry>;
  readonly linked: LinkedInFile;
}

const linkedTarget = <Zone>(linked: Option.Option<Zone>): LinkedTarget<Zone> =>
  Option.match(linked, {
    onNone: () => ({ kind: "no-linked-zone" }),
    onSome: (zone) => ({ kind: "linked", zone }),
  });

const linkedLeft = <Zone>(linked: Option.Option<Zone>): LinkedLeft<Zone> =>
  Option.match(linked, {
    onNone: () => ({ kind: "nothing" }),
    onSome: (zone) => ({ kind: "left-alone", zone }),
  });

/**
 * The rule for the pull zones of a run that deploys or creates, said once:
 * a caller prepares what the answer names before anything is created, and
 * switches on the same answer afterwards. It reads nothing and knows no
 * zone: the entries and the linked zone are the caller's values.
 *
 * | creates | assets | list    | `assets`       | `linked`      |
 * | ------- | ------ | ------- | -------------- | ------------- |
 * | no      | no     | any     | `not-deployed` | `no-creation` |
 * | no      | yes    | empty   | `derived`      | `no-creation` |
 * | no      | yes    | entries | `listed`       | `no-creation` |
 * | yes     | no     | empty   | `not-deployed` | `record`      |
 * | yes     | no     | entries | `not-deployed` | `leave`       |
 * | yes     | yes    | empty   | `linked`       | `record`      |
 * | yes     | yes    | entries | `listed`       | `leave`       |
 *
 * After the creation, with the linked zone the creation answered or none:
 * `linked` answers that zone as the target, or `no-linked-zone`; `leave`
 * answers `left-alone` with the zone, or `nothing`.
 *
 * `linked` is none for a zone that is no linked zone to a configuration
 * (`recordableLinkedZone`): the caller hands in that answer, so that the
 * recorder and the targets cannot disagree.
 */
export const zonesOfRun = <Assets, Entry>(given: {
  /** Whether the run creates the script. */
  readonly creates: boolean;
  /** The assets the run deploys; none when it deploys none. */
  readonly assets: Option.Option<Assets>;
  /** The configuration's list of pull zones, in its order: entries with an id or without. */
  readonly listed: ReadonlyArray<Entry>;
}): ZonesOfRun<Assets, Entry> => {
  const { creates, listed } = given;
  const entries = Arr.isNonEmptyReadonlyArray(listed)
    ? Option.some(listed)
    : Option.none();
  const linked: LinkedInFile = creates
    ? Option.match(entries, {
        onNone: (): LinkedInFile => ({ kind: "record" }),
        onSome: (): LinkedInFile => ({ kind: "leave", after: linkedLeft }),
      })
    : { kind: "no-creation" };
  const assets = Option.match(given.assets, {
    onNone: (): AssetsZones<Assets, Entry> => ({ kind: "not-deployed" }),
    onSome: (deployed) =>
      Option.match(entries, {
        onSome: (held): AssetsZones<Assets, Entry> => ({
          kind: "listed",
          assets: deployed,
          entries: held,
        }),
        onNone: (): AssetsZones<Assets, Entry> =>
          creates
            ? { kind: "linked", assets: deployed, after: linkedTarget }
            : { kind: "derived", assets: deployed },
      }),
  });
  return { assets, linked };
};

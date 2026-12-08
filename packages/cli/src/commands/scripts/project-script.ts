import { dirname, relative } from "node:path";
import {
  decodeScriptsConfig,
  recordPullZone,
  recordPullZoneId,
  recordScriptId,
  removeScriptId,
} from "@bunny.net/config";
import { ProjectConfig } from "@bunny.net/effect-kit";
import {
  type ChosenOutcome,
  type IdIn,
  type LinkRefusal,
  type MergeOutcome,
  NoLinkedScript,
  type ProjectScript,
  projectScript,
  type RecordId,
  type RecordZoneEntry,
  type RecordZoneId,
  type RemoveId,
  recordChosenScript,
  recordedZoneIdFrom,
  type ScriptId,
  ScriptLinkUnusable,
  ScriptNotFound,
  scriptIdFrom,
  type ZoneRecording,
  type ZonesIn,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { Output } from "@/core/effect/output.ts";
import { boundConfig, ConfigNamesNoScript, rerun } from "./config-flag.ts";
import {
  printableKey,
  readScriptsProject,
  type ScriptsProjectFile,
} from "./project-config.ts";

/**
 * Which script a command of the family means: the one place the commands
 * ask, in a project with a `scripts` section in its `bunny.jsonc` and in
 * one without. It reads the configuration, has the model resolve the
 * script (and merge a link beside the file into it), says what was done,
 * and words the failures of that with the paths as the person reads them.
 */

/** How a script's id is put into a `bunny.jsonc`: the config package's edit, in the model's terms. */
export const recordId: RecordId = (text, id) =>
  Option.fromNullable(recordScriptId(text, id));

/** How a script's id is taken out of a `bunny.jsonc`. */
export const removeId: RemoveId = (text, id) =>
  Option.fromNullable(removeScriptId(text, id));

/** The script a `bunny.jsonc` names by id, or none: when it names none, has no section, or does not decode. */
export const idIn: IdIn = (text) => {
  const decoded = decodeScriptsConfig(text);
  return decoded.kind === "config" && decoded.value.id !== undefined
    ? scriptIdFrom(decoded.value.id)
    : Option.none();
};

/** The pull zones a `bunny.jsonc` lists, in its order: none when it lists none, has no section, or does not decode. */
export const zonesIn: ZonesIn = (text) => {
  const decoded = decodeScriptsConfig(text);
  return decoded.kind === "config"
    ? (decoded.value.pullZones ?? []).map((entry) => ({
        id: Option.flatMap(Option.fromNullable(entry.id), recordedZoneIdFrom),
        name: Option.fromNullable(entry.name),
      }))
    : [];
};

/** How a pull zone is put into a `bunny.jsonc` that lists none: the config package's edit, in the model's terms. */
export const recordZoneEntry: RecordZoneEntry = (text, zone) =>
  Option.fromNullable(
    recordPullZone(
      text,
      Option.match(zone.name, {
        onNone: () => ({ id: zone.id }),
        onSome: (name) => ({ id: zone.id, name }),
      }),
    ),
  );

/** How a zone is recorded in a `bunny.jsonc` that lists none. */
export const ENTRY_RECORDING: ZoneRecording = {
  kind: "entry",
  edit: recordZoneEntry,
  zonesIn,
};

/** How an id is put into the entry of a `bunny.jsonc` that lists a zone by name alone. */
export const recordZoneIdAt: RecordZoneId = (text, entry, id) =>
  Option.fromNullable(recordPullZoneId(text, entry.index, entry.name, id));

/** How a command takes a script's id, which is what the hint of a missing one tells the person to pass. */
export type IdArgument = "positional" | "flag" | "deploy";

/** The project's configuration names no script, nothing beside it does, and no id was given. */
export class ScriptsIdMissing extends Data.TaggedError("ScriptsIdMissing")<{
  /** The configuration file, as a sentence names it (the project's `shown`). */
  readonly path: string;
  readonly argument: IdArgument;
  /** Set when the section holds a valid `scripts.name`: that name, as written (print it escaped), and whether the hint offers `bunny scripts create`, which the command decides. Absent when the section has no name. */
  readonly named?: { readonly name: string; readonly offersCreate: boolean };
  /** The file given to `--config`, relative to the working directory: what a remedy passes on. */
  readonly config: Option.Option<string>;
}> {}

/**
 * The script the configuration's file names does not exist: the port's
 * `ScriptNotFound`, carried whole, with the file that names it, since that
 * is where the remedy is.
 */
export class ConfiguredScriptNotFound extends Data.TaggedError(
  "ConfiguredScriptNotFound",
)<{
  readonly cause: ScriptNotFound;
  /** The configuration file, as a sentence names it (the project's `shown`). */
  readonly path: string;
}> {}

/** A reason a link file was not read or not removed, as the words that follow a link's name. One closed list. */
export const linkRefusalText = (reason: LinkRefusal): string => {
  if (reason.kind === "unavailable") return reason.code;
  switch (reason.why) {
    case "link":
      return "it is a symbolic link";
    case "directory-link":
      return ".bunny is a symbolic link";
    case "not-file":
      return "it is not a file";
    case "too-long":
      return "it is larger than 64 KiB";
  }
};

/** A link file that is no longer read and could not be removed, with why. */
export const linkNotRemovedLine = (link: string, reason: LinkRefusal): string =>
  `Could not remove ${link} (${linkRefusalText(reason)}). It is no longer read: remove it.`;

/** The lines of a merge, in order. Every word is written here; the two paths are the person's own, as read from where they are. */
export const mergeLines = (
  outcome: MergeOutcome,
  path: string,
  link: string,
): ReadonlyArray<readonly ["success" | "warn", string]> => {
  const notRemoved = (reason: LinkRefusal) =>
    ["warn", linkNotRemovedLine(link, reason)] as const;
  switch (outcome.kind) {
    case "merged":
      return outcome.link.removed
        ? [
            [
              "success",
              `Wrote scripts.id ${outcome.id} to ${path} and removed ${link}. Commit ${path}.`,
            ],
          ]
        : [
            [
              "success",
              `Wrote scripts.id ${outcome.id} to ${path}. Commit it.`,
            ],
            notRemoved(outcome.link.reason),
          ];
    case "already":
      return outcome.link.removed ? [] : [notRemoved(outcome.link.reason)];
    case "other":
      return [
        [
          "warn",
          `${path} names script ${outcome.found}, and ${link} names script ${outcome.id}. Using ${outcome.found}; remove ${link}.`,
        ],
      ];
    case "not-placed":
      return [
        [
          "warn",
          `Could not add scripts.id to ${path}: a comment is where it would go. Add "id": ${outcome.id} to the scripts section by hand; ${link} is used until then.`,
        ],
      ];
    case "write-failed":
      return [
        [
          "warn",
          `Could not write scripts.id to ${path} (${outcome.code}). Check the file, then add "id": ${outcome.id} to the scripts section by hand; ${link} is used until then.`,
        ],
      ];
  }
};

/** What a command knows once its script is resolved. */
export interface ResolvedScript {
  readonly script: ProjectScript<ScriptsProjectFile>;
  /** The project's configuration, when it has one. */
  readonly configuration: Option.Option<ScriptsProjectFile>;
}

/**
 * Resolve the script, in either mode.
 *
 * - `merge: false` uses a link beside the configuration without writing
 *   it: `delete`'s, which removes the link once the script is gone.
 * - `using: "always"` prints the `Using <path>` line for a configuration
 *   above the working directory whenever a script is named or is to be
 *   created (`deploy`, which also takes its file from it); otherwise only
 *   when the file or the link beside it named the script. The line carries
 *   the script only when the configuration's file names it: a script that
 *   comes from a link is not in the file until the merge says so, on the
 *   line after.
 * - `file: "needed"` is for a command that reads more than the script
 *   from the configuration (`deploy`, its file): a `bunny.jsonc` that
 *   cannot be read as one fails it also when an id is typed. Without it,
 *   a typed id goes through past such a file.
 */
export const resolveProjectScript = (
  given: Option.Option<ScriptId>,
  options: {
    readonly merge?: boolean;
    readonly using?: "always";
    readonly file?: "needed";
  } = {},
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const config = yield* ProjectConfig;
    const from = yield* config.directory();
    // With an id typed, a command that takes nothing else from the file does not need it: a `bunny.jsonc` that cannot be read as one is passed over, as it was before the family read the file (owner, 2026-12-03). Whether it has a `scripts` section is then not known, and the run goes on as in a project without one.
    const configuration =
      Option.isSome(given) && options.file !== "needed"
        ? yield* readScriptsProject.pipe(
            Effect.catchTags({
              ScriptsConfigInvalid: () => Effect.succeed(Option.none()),
              ProjectFileUnavailable: () => Effect.succeed(Option.none()),
            }),
          )
        : yield* readScriptsProject;
    const shown = (path: string) => relative(from, path);
    let announced = false;
    const using = (id: Option.Option<ScriptId>) =>
      Effect.suspend(() => {
        if (announced || Option.isNone(configuration)) return Effect.void;
        announced = true;
        const { here } = configuration.value;
        if (here) return Effect.void;
        // A path given to `--config` is escaped where it holds a character that is not seen; a file found by the search is printed as it was found.
        const path = configuration.value.shown;
        return output.info(
          Option.match(id, {
            onNone: () => `Using ${path}`,
            onSome: (script) => `Using ${path} (script ${script})`,
          }),
        );
      });
    const script = yield* projectScript(
      given,
      configuration,
      { edit: recordId, idIn, merge: options.merge ?? true },
      {
        merged: (outcome, site) =>
          Effect.gen(function* () {
            yield* using(Option.none());
            for (const [level, line] of mergeLines(
              outcome,
              shown(site.path),
              shown(site.link),
            )) {
              yield* output[level](line);
            }
          }),
      },
    ).pipe(
      Effect.catchTag("ScriptLinkUnusable", (failure) =>
        Effect.fail(
          new ScriptLinkUnusable({
            link: shown(failure.link),
            path: shown(failure.path),
            reason: failure.reason,
          }),
        ),
      ),
    );
    if (script._tag === "named") {
      if (script.from === "configuration") yield* using(Option.some(script.id));
      else if (script.from !== "argument" || options.using === "always") {
        yield* using(Option.none());
      }
    } else if (options.using === "always" && Option.isSome(script.creation)) {
      // A script to create is taken from the file too. A project that names nothing fails with the file's name in its own sentence, and no line before it.
      yield* using(Option.none());
    }
    return { script, configuration } satisfies ResolvedScript;
  });

/**
 * The failure of a project that names no script, for a command that has no
 * other way to find one. It reads no file: the name a section holds comes
 * from the model's answer (`unnamed.creation`), and whether a link was
 * looked for from `unnamed.links`. `offersCreate` says whether the hint may
 * send the person to `bunny scripts create` for that name: `delete` says
 * no, since there is nothing to delete once it is created. The file given
 * to `--config`, which a remedy passes on, is read here, so that no caller
 * can leave it out.
 */
export const noScript = (
  unnamed: Extract<ProjectScript<ScriptsProjectFile>, { _tag: "unnamed" }>,
  argument: IdArgument,
  offersCreate = true,
): Effect.Effect<
  never,
  NoLinkedScript | ScriptsIdMissing | ConfigNamesNoScript,
  ProjectConfig
> =>
  Effect.flatMap(
    boundConfig,
    (
      config,
    ): Effect.Effect<
      never,
      NoLinkedScript | ScriptsIdMissing | ConfigNamesNoScript
    > => {
      // The model's answer says which project this is: where a picked script would be remembered.
      if (unnamed.remember !== "here") {
        return Effect.fail(
          new ScriptsIdMissing({
            path: unnamed.remember.configuration.shown,
            argument,
            config,
            ...Option.match(unnamed.creation, {
              onNone: () => ({}),
              onSome: (creation) => ({
                named: { name: creation.name, offersCreate },
              }),
            }),
          }),
        );
      }
      switch (unnamed.links) {
        // No link was looked for: the run was given a file, which names no script.
        case "ignored":
          if (Option.isSome(config)) {
            return Effect.fail(
              new ConfigNamesNoScript({ path: config.value, argument, config }),
            );
          }
          break;
        case "counted":
          break;
      }
      return Effect.fail(new NoLinkedScript());
    },
  );

/**
 * Run a request on a script that was resolved: when the configuration's
 * file names it and the API answers that it does not exist, the failure
 * says which file names it. An id that was typed, or that a link names and
 * no file holds, fails as it always did.
 */
export const onNamedScript =
  (resolved: ResolvedScript) =>
  <A, E, R>(
    request: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ConfiguredScriptNotFound, R> => {
    const { script, configuration } = resolved;
    if (
      script._tag !== "named" ||
      !script.written ||
      Option.isNone(configuration)
    ) {
      return request;
    }
    // The file as the hint names it.
    const path = configuration.value.shown;
    return Effect.catchAll(
      request,
      (failure): Effect.Effect<never, E | ConfiguredScriptNotFound> =>
        failure instanceof ScriptNotFound && failure.id === script.id
          ? Effect.fail(new ConfiguredScriptNotFound({ cause: failure, path }))
          : Effect.fail(failure),
    );
  };

/** The lines of recording a picked script, in order. */
export const chosenLines = (
  outcome: ChosenOutcome,
  id: ScriptId,
  path: string,
): ReadonlyArray<readonly ["success" | "warn", string]> => {
  switch (outcome.kind) {
    case "written":
      return [["success", `Wrote scripts.id ${id} to ${path}. Commit it.`]];
    case "already":
      return [];
    case "other":
      return [
        [
          "warn",
          `${path} now names script ${outcome.found}; it was not changed.`,
        ],
      ];
    case "not-placed":
      return [
        [
          "warn",
          `Could not add scripts.id to ${path}: a comment is where it would go. Add "id": ${id} to the scripts section by hand.`,
        ],
      ];
    case "write-failed":
      return [
        [
          "warn",
          `Could not write scripts.id to ${path} (${outcome.code}). Check the file, then add "id": ${id} to the scripts section by hand.`,
        ],
      ];
  }
};

/** Record a script picked for a configured project as its `scripts.id`, and say what that came to. */
export const recordPicked = (configuration: ScriptsProjectFile, id: ScriptId) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const outcome = yield* recordChosenScript(configuration.file, id, {
      edit: recordId,
      idIn,
    });
    for (const [level, line] of chosenLines(outcome, id, configuration.shown)) {
      yield* output[level](line);
    }
  });

/** The remedy of a section that names a script to create and no id, for a command that offers `create`: run it where the file is, since `create` writes only the working directory's file, never one above; or, for a file given to `--config`, run it with that file. */
const createItHint = (
  path: string,
  argument: "flag" | "positional",
  config: Option.Option<string>,
): string => {
  const pass = argument === "flag" ? "pass --id" : "pass an id";
  if (Option.isSome(config)) {
    return `Run \`${rerun("create", config)}\` to create it and write its id, or set scripts.id in ${path}, or ${pass}; \`bunny scripts list\` shows the ids.`;
  }
  const directory = dirname(path);
  // The two a person is most often in, in words; a path otherwise.
  const where =
    directory === "."
      ? "this directory"
      : directory === ".."
        ? "the directory above"
        : directory;
  return `Run \`bunny scripts create\` in ${where} to create it and write its id, or set scripts.id in ${path}, or ${pass}; \`bunny scripts list\` shows the ids.`;
};

const idMissingHint = (failure: ScriptsIdMissing): string => {
  const { argument } = failure;
  if (failure.named?.offersCreate === true && argument !== "deploy") {
    return createItHint(failure.path, argument, failure.config);
  }
  switch (argument) {
    case "deploy":
      // Under --config no link is read, so the sentence about where one is read is left out.
      return Option.isSome(failure.config)
        ? "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id."
        : "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id. A link is read only from the directory of that file.";
    case "flag":
      return "Set scripts.id in it, or pass --id; `bunny scripts list` shows the ids.";
    case "positional":
      return "Set scripts.id in it, or pass an id; `bunny scripts list` shows the ids.";
  }
};

/** How the failures of resolving a project's script read, for the family's table. */
export const projectScriptErrors = {
  ScriptsIdMissing: (failure: ScriptsIdMissing) => ({
    // The variant keeps the sentence's start, which people and agents match on.
    message:
      failure.named === undefined
        ? `${failure.path} names no script.`
        : `${failure.path} names no script: it has scripts.name ${printableKey(failure.named.name)} and no scripts.id.`,
    hint: idMissingHint(failure),
  }),
  ScriptLinkUnusable: (failure: ScriptLinkUnusable) => ({
    message:
      failure.reason.kind === "unavailable"
        ? `Could not read ${failure.link} (${failure.reason.code}).`
        : `${failure.link} cannot be used: ${linkRefusalText(failure.reason)}.`,
    hint: `Remove it, or set scripts.id in ${failure.path}.`,
  }),
};

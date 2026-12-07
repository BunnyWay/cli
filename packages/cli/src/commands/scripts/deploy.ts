import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { decodeScriptsConfig, recordScriptId } from "@bunny.net/config";
import { Progress } from "@bunny.net/effect-kit";
import {
  type CreatableKind,
  createRecorded,
  deployTarget,
  type IdIn,
  prepareRecording,
  publishLatest,
  type RecordId,
  resolveScript,
  ScriptCreatedNotRecorded,
  type ScriptCreationUnread,
  type ScriptId,
  ScriptIdNotRecordable,
  ScriptRepository,
  scriptIdFrom,
  uploadCode,
} from "@bunny.net/scripting";
import { type Context, Data, Effect, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { codeOf, look } from "@/core/effect/host/looked.ts";
import { Output } from "@/core/effect/output.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { InvalidScriptId, scripts } from "./family.ts";
import { printLiveAt, zonesOf } from "./live-at.ts";
import {
  mainPath,
  printableKey,
  readScriptsProject,
  scriptsConfigErrors,
} from "./project-config.ts";
import {
  type FlagGivenTwice,
  flagGivenTwiceError,
  type TextFlag,
  textFlag,
} from "./text-flag.ts";

const COMMAND = "deploy [file] [id]";
const DESCRIPTION = "Deploy code to an Edge Script.";

const ARG_FILE = "file";
const ARG_FILE_DESCRIPTION =
  "Built file to deploy (default: scripts.main of bunny.jsonc)";
const ARG_ID = "id";
const ARG_ID_DESCRIPTION =
  "Edge Script ID (default: scripts.id; no section: the link)";
const ARG_SKIP_PUBLISH = "skip-publish";
const ARG_SKIP_PUBLISH_DESCRIPTION = "Upload code without publishing";
const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION =
  "Create the script bunny.jsonc names, with a pull zone, when it has no id";

export interface DeployArgs {
  // Optional, so the parser also takes it as a flag, in every spelling a flag has.
  [ARG_FILE]?: TextFlag;
  [ARG_ID]?: number;
  [ARG_SKIP_PUBLISH]?: boolean;
  [ARG_FORCE]?: boolean;
}

/** The file to deploy is not there. */
class DeployFileMissing extends Data.TaggedError("DeployFileMissing")<{
  /** As given, or as the configuration names it, from where the command runs. */
  readonly file: string;
  /** The file was typed, is a whole number, and no id was given: an id was probably meant. */
  readonly looksLikeId: boolean;
  /** The configuration file that named it, when none was typed. */
  readonly namedBy: Option.Option<string>;
}> {}

/** The system's codes for "nothing has that name". */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** The configuration's `main` is there and is not a file: a directory, or something that is never opened, since a pipe would be waited on for ever. What is typed as the argument is left to the read. */
class ScriptsMainNotAFile extends Data.TaggedError("ScriptsMainNotAFile")<{
  /** The configuration file. */
  readonly path: string;
  /** What `main` names, from where the command runs. */
  readonly main: string;
  readonly what: "a directory" | "something that is not a file";
}> {}

/** The configuration's `main` is a file the system would not let be read. */
class ScriptsMainUnreadable extends Data.TaggedError("ScriptsMainUnreadable")<{
  /** The configuration file. */
  readonly path: string;
  /** What `main` names, from where the command runs. */
  readonly main: string;
  /** The system's code, never its message, which holds an absolute path. */
  readonly code: string;
}> {}

/** No file was given and the project has no configuration that names one. */
class DeployFileNotGiven extends Data.TaggedError("DeployFileNotGiven") {}

/** The project's configuration names no script and no id was given. The link file is not consulted beside a configuration. */
class ScriptsIdMissing extends Data.TaggedError("ScriptsIdMissing")<{
  /** The configuration file. */
  readonly path: string;
}> {}

/**
 * The project's configuration names a script to create, and `--force` was
 * not given. Creating a script and a pull zone is never done on the
 * command's own word, and never asked: it takes the flag (owner,
 * 2026-12-02).
 */
class ScriptCreationNeedsForce extends Data.TaggedError(
  "ScriptCreationNeedsForce",
)<{
  /** The name, as the configuration has it. */
  readonly name: string;
  readonly kind: CreatableKind;
  /** The configuration file. */
  readonly path: string;
}> {}

/**
 * The API answered the creation with success, in a form that cannot be
 * read as a script: the port's `ScriptCreationUnread`, with the
 * configuration file as the person reads it, since that is where the id
 * goes once the script is found.
 */
class DeployCreationUnread extends Data.TaggedError("DeployCreationUnread")<{
  readonly name: string;
  /** The configuration file. */
  readonly path: string;
}> {}

/** How a script's id is put into a `bunny.jsonc`: the config package's edit, in the model's terms. */
const recordId: RecordId = (text, id) =>
  Option.fromNullable(recordScriptId(text, id));

/** The script a `bunny.jsonc` names by id, or none: when it names none, has no section, or does not decode. */
const idIn: IdIn = (text) => {
  const decoded = decodeScriptsConfig(text);
  return decoded.kind === "config" && decoded.value.id !== undefined
    ? scriptIdFrom(decoded.value.id)
    : Option.none();
};

/** What a creation can fail with: the port's own channel, so that a member added there must be sorted here. */
type CreationFailure = Effect.Effect.Error<
  ReturnType<Context.Tag.Service<typeof ScriptRepository>["create"]>
>;

/**
 * Whether a script may exist after its creation failed this way, and why,
 * for the person who will have to look: nothing when the failure says
 * nothing was created.
 *
 * Modelled on `stopsTheWait`, with no `default`: a failure added to the
 * port's channel does not compile until it has an arm.
 *
 * - Nothing was sent: no login, no such profile, an input the client
 *   itself refused.
 * - Refused: a status from 400 to 499. (A 408 among them: the API is not
 *   known to answer one.)
 * - Not known: the API could not be reached, whatever the code, since a
 *   request cut after it arrived reads the same as one that never left;
 *   any other status, a 3xx and a 5xx alike; an answer that was a success
 *   and could not be read.
 */
export const creationMayHaveHappened = (
  failure: CreationFailure | ScriptCreationUnread,
): Option.Option<string> => {
  const refused = (status: number) => status >= 400 && status <= 499;
  switch (failure._tag) {
    case "NotLoggedIn":
    case "ProfileNotFound":
    case "ApiInputRejected":
      return Option.none();
    case "ApiRejected":
    case "ApiGarbled":
      return refused(failure.status)
        ? Option.none()
        : Option.some(`the API answered ${failure.status}`);
    case "ApiDrift":
    case "ScriptCreationUnread":
      return Option.some("the API's answer could not be read");
    case "ApiUnreachable":
      return Option.some(
        `the bunny.net API could not be reached (${failure.code ?? "no answer"})`,
      );
  }
};

/** The project's configuration names no file and none was given. */
class ScriptsMainMissing extends Data.TaggedError("ScriptsMainMissing")<{
  /** The configuration file. */
  readonly path: string;
}> {}

/** The file is there and cannot be read: a directory, or one this user may not open. */
class DeployFileUnreadable extends Data.TaggedError("DeployFileUnreadable")<{
  /** The system's own sentence. */
  readonly reason: string;
}> {}

/** The script a deploy created, as the document says it. */
interface DeployCreated {
  readonly id: ScriptId;
  /** The name the API answered. */
  readonly name: string;
  readonly type: CreatableKind;
  readonly hostname: string | null;
  /** The file its id was written to, as the command prints it. */
  readonly configFile: string;
}

interface DeployResult {
  readonly id: ScriptId;
  readonly file: string;
  readonly published: boolean;
  /** Present only when this deploy created the script. */
  readonly created?: DeployCreated;
}

/**
 * `scripts deploy`, as a program over the family's services: what the
 * command runs, and what its test runs on in-memory ones.
 */
export const runDeploy = (
  args: DeployArgs & Pick<GlobalArgs, "output" | "verbose">,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const given = args[ARG_ID];
    // The order of the checks is the command's own: the arguments, then the configuration, then the script, then the file, then the login.
    const idGiven =
      given === undefined
        ? Option.none()
        : Option.some(
            yield* Option.match(scriptIdFrom(given), {
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new InvalidScriptId({ given })),
            }),
          );
    // An empty file is no file, as for every text flag of the family.
    const fileGiven = Option.filter(
      yield* textFlag(ARG_FILE, args[ARG_FILE]),
      (text) => text !== "",
    );
    const target = deployTarget({
      id: idGiven,
      file: fileGiven,
      configuration: yield* readScriptsProject,
    });

    // The mode is the model's to say. Beside a configuration the link is not read: `resolveScript` is not called there.
    // The script, when it exists already; none when the configuration names one to create, which is done after the file is read.
    let known: Option.Option<ScriptId>;
    if (target.mode === "link") {
      known = Option.some(
        yield* resolveScript(
          target.script.from === "argument"
            ? Option.some(target.script.id)
            : Option.none(),
        ),
      );
    } else {
      const { path, here } = target.configuration;
      if (target.script.from === "missing") {
        return yield* Effect.fail(new ScriptsIdMissing({ path }));
      }
      known =
        target.script.from === "creation"
          ? Option.none()
          : Option.some(target.script.id);
      // Text output shows neither the id nor the file that chose it, and a file further up chooses for every directory below.
      if (!here) {
        yield* output.info(
          target.script.from === "configuration"
            ? `Using ${path} (script ${target.script.id})`
            : `Using ${path}`,
        );
      }
      if (args.verbose) yield* output.debug(`Configuration: ${path}`);
    }

    // What the configuration names is a mistake in the project's file when it is wrong, and is said as one, with the key; what was typed is read as it is.
    let source: {
      /** Where the file is. */
      readonly path: string;
      /** As the person would have typed it from where the command runs. */
      readonly file: string;
      /** The configuration file that named it, when none was typed. */
      readonly namedBy: Option.Option<string>;
    };
    if (target.mode === "configuration" && target.file.from === "main") {
      const { configuration } = target;
      const path = mainPath(configuration, target.file.main);
      source = {
        path,
        file: relative(configuration.from, path),
        namedBy: Option.some(configuration.path),
      };
    } else if (target.file.from === "argument") {
      source = {
        path: resolve(target.file.path),
        file: target.file.path,
        namedBy: Option.none(),
      };
    } else {
      return yield* Effect.fail(
        target.mode === "link"
          ? new DeployFileNotGiven()
          : new ScriptsMainMissing({ path: target.configuration.path }),
      );
    }
    const { path, file, namedBy } = source;
    // What has the name, or the system's code when it will not say. For what the configuration names, only "nothing has that name" is "not found": any other refusal (a directory on the way that may not be entered, a link to itself) is said with its code. A typed file the system will not look at is "not found", as it always was.
    const found = yield* Effect.sync(() => look(() => statSync(path)));
    if ("code" in found) {
      if (Option.isSome(namedBy) && !ABSENT.has(found.code)) {
        return yield* Effect.fail(
          new ScriptsMainUnreadable({
            path: namedBy.value,
            main: file,
            code: found.code,
          }),
        );
      }
      return yield* Effect.fail(
        new DeployFileMissing({
          file,
          looksLikeId:
            Option.isNone(namedBy) &&
            Option.isNone(idGiven) &&
            /^[1-9][0-9]*$/.test(file),
          namedBy,
        }),
      );
    }
    // A directory typed as the argument is there, and is refused when it is read. What the configuration names is held to a file before it is opened: a pipe would be waited on for ever.
    if (Option.isSome(namedBy)) {
      if (!found.facts.isFile()) {
        return yield* Effect.fail(
          new ScriptsMainNotAFile({
            path: namedBy.value,
            main: file,
            what: found.facts.isDirectory()
              ? "a directory"
              : "something that is not a file",
          }),
        );
      }
    }
    const code = yield* Effect.tryPromise({
      try: () => Bun.file(path).text(),
      catch: (cause) =>
        Option.match(namedBy, {
          onNone: () =>
            new DeployFileUnreadable({
              reason: cause instanceof Error ? cause.message : String(cause),
            }),
          onSome: (configured) =>
            new ScriptsMainUnreadable({
              path: configured,
              main: file,
              code: codeOf(cause),
            }),
        }),
    });

    // A script to create. Everything that can be refused here is refused before the login and before anything exists: the file could be read (above), the id can be recorded, and the flag was given.
    const creation =
      target.mode === "configuration" && target.script.from === "creation"
        ? Option.some({
            ...target.script,
            configuration: target.configuration,
          })
        : Option.none();
    const recordable = yield* Effect.transposeMapOption(creation, (wanted) =>
      Effect.gen(function* () {
        const { configuration } = wanted;
        const prepared = yield* prepareRecording(configuration.file, {
          edit: recordId,
          idIn,
        }).pipe(
          // Worded from its own fields: the path the person reads is put in it here.
          Effect.mapError(
            (refused) =>
              new ScriptIdNotRecordable({
                ...refused,
                path: configuration.path,
              }),
          ),
        );
        if (args[ARG_FORCE] !== true) {
          return yield* Effect.fail(
            new ScriptCreationNeedsForce({
              name: wanted.name,
              kind: wanted.kind,
              path: configuration.path,
            }),
          );
        }
        return { ...wanted, prepared };
      }),
    );
    yield* requireLogin;

    let id: ScriptId;
    let created: Option.Option<DeployCreated> = Option.none();
    if (Option.isSome(recordable)) {
      const { name, kind, configuration, prepared } = recordable.value;
      const progress = yield* Progress;
      const made = yield* createRecorded(
        prepared,
        { name, kind },
        {
          // The step is shown over the creation alone: it is gone when a line below is printed.
          creating: Effect.asVoid(
            progress.start(`Creating script ${printableKey(name)}...`),
          ),
          created: (script) =>
            output.success(
              `Created script ${printableKey(script.name)} (${script.id}).`,
            ),
          creationFailed: (failure) =>
            Option.match(creationMayHaveHappened(failure), {
              onNone: () => Effect.void,
              onSome: (why) =>
                output.warn(
                  `Script ${printableKey(name)} may have been created: ${why}. Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in ${configuration.path} to its id before deploying again.`,
                ),
            }),
          recorded: () =>
            output.success(
              `Wrote scripts.id to ${configuration.path}. Commit it: without it, deploy --force creates another script.`,
            ),
          notRecorded: (failure) =>
            output.warn(
              `The id of script ${printableKey(failure.name)} (${failure.id}) was not written to ${configuration.path}.`,
            ),
        },
      ).pipe(
        // Worded from their own fields: the path the person reads is put in them here.
        Effect.mapError((failure) => {
          switch (failure._tag) {
            case "ScriptCreatedNotRecorded":
              return new ScriptCreatedNotRecorded({
                ...failure,
                path: configuration.path,
              });
            case "ScriptCreationUnread":
              return new DeployCreationUnread({
                name: failure.name,
                path: configuration.path,
              });
            default:
              return failure;
          }
        }),
      );
      id = made.script.id;
      created = Option.some({
        id: made.script.id,
        name: made.script.name,
        type: kind,
        // As `create`'s document: null when the API answers no zone, the address as sent otherwise.
        hostname: made.script.pullZones[0]?.hostname ?? null,
        configFile: configuration.path,
      });
    } else {
      // No script to create means one was resolved above: the model's two answers are the only ones. Said as a defect of this command, not thrown.
      id = yield* Option.match(known, {
        onSome: (resolved) => Effect.succeed(resolved),
        onNone: () =>
          Effect.dieMessage("deploy: neither a script nor one to create"),
      });
    }

    yield* Progress.step("Uploading code...")(uploadCode(id, code));
    yield* output.success("Code uploaded.");

    const published = !args[ARG_SKIP_PUBLISH];
    if (published) {
      yield* Progress.step("Publishing...")(publishLatest(id));
      yield* output.success("Deployment published.");
    }
    const result: DeployResult = {
      id,
      file,
      published,
      ...Option.match(created, {
        onNone: () => ({}),
        onSome: (script) => ({ created: script }),
      }),
    };
    if (args.output === "json" || !published) return result;

    // Where it is live, for a person: the script is read for its pull zones only now, after the publish.
    const script = yield* Effect.flatMap(ScriptRepository, (repository) =>
      repository.get(id),
    );
    yield* printLiveAt(script, yield* zonesOf(script), args.verbose);
    return result;
  });

/** How the failures of `deploy` read, beside the family's. */
export const deployErrors = {
  ...scriptsConfigErrors,
  FlagGivenTwice: (failure: FlagGivenTwice) => flagGivenTwiceError(failure),
  DeployFileMissing: (failure: DeployFileMissing) => ({
    message: `File not found: ${failure.file}`,
    ...(failure.looksLikeId
      ? {
          hint: `To deploy to script ${failure.file}, pass it as --id ${failure.file}.`,
        }
      : Option.match(failure.namedBy, {
          onNone: () => ({}),
          onSome: (path) => ({ hint: `Named by scripts.main in ${path}.` }),
        })),
  }),
  ScriptsMainNotAFile: (failure: ScriptsMainNotAFile) => ({
    message: `scripts.main in ${failure.path} names ${failure.what}: ${failure.main}`,
    hint: "Name the built file.",
  }),
  ScriptsMainUnreadable: (failure: ScriptsMainUnreadable) => ({
    message: `Could not read ${failure.main} (${failure.code}).`,
    hint: `Named by scripts.main in ${failure.path}.`,
  }),
  DeployFileNotGiven: {
    message: "No file to deploy.",
    hint: "Pass the built file, or name it as scripts.main in bunny.jsonc.",
  },
  ScriptsIdMissing: (failure: ScriptsIdMissing) => ({
    message: `${failure.path} names no script.`,
    hint: "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id. The linked script is not used beside a scripts section.",
  }),
  ScriptCreationNeedsForce: (failure: ScriptCreationNeedsForce) => ({
    message: `${failure.path} names script ${printableKey(failure.name)}, which has no id: deploying would create a new ${failure.kind} script and a pull zone.`,
    hint: "Pass --force to create them, or set scripts.id to deploy to an existing script.",
  }),
  ScriptIdNotRecordable: (failure: ScriptIdNotRecordable) =>
    failure.reason.kind === "unavailable"
      ? {
          message: `${failure.path} cannot be written to (${failure.reason.code}), and the id of the script to create has to be written there. Nothing was created.`,
          hint: "Make the file writable, or create the script with `bunny scripts create` and set scripts.id by hand.",
        }
      : {
          message: `Could not work out where to add scripts.id in ${failure.path}, so nothing was created.`,
          hint: 'Put the opening brace of "scripts" on a line with no comment that continues below it, or create the script with `bunny scripts create` and set scripts.id by hand.',
        },
  ScriptCreatedNotRecorded: (failure: ScriptCreatedNotRecorded) => {
    const made = `Created script ${printableKey(failure.name)} (${failure.id})`;
    const add = `Add "id": ${failure.id} to the scripts section of ${failure.path}, then deploy again. Without it, deploy --force creates another script.`;
    switch (failure.reason.kind) {
      case "unavailable":
        return {
          message: `${made}, but could not write its id to ${failure.path} (${failure.reason.code}).`,
          hint: `Check ${failure.path} first: a write that failed midway can leave it damaged. ${add}`,
        };
      case "gone":
        return {
          message: `${made}, but could not write its id to ${failure.path}: the file is no longer there.`,
          hint: `Put ${failure.path} back with "id": ${failure.id} in its scripts section, then deploy again. Without it, deploy --force creates another script.`,
        };
      case "changed":
        return {
          message: `${made}, but could not write its id to ${failure.path}: the file changed during the deploy.`,
          hint: add,
        };
      case "has-id":
        return {
          message: `${made}, and ${failure.path} now names script ${failure.reason.found}.`,
          hint: `Two scripts may exist. Keep the id you want in ${failure.path}; \`bunny scripts delete\` removes the other script; look for its pull zone too.`,
        };
    }
  },
  // `create`'s own entry for the port's failure speaks of creating again; here the remedy is the id in the file, which is named as the person reads it.
  DeployCreationUnread: (failure: DeployCreationUnread) => ({
    message: `bunny.net answered the creation of ${printableKey(failure.name)} with success, in a form this version of the CLI cannot read: the script may exist.`,
    hint: `Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in ${failure.path} to its id.`,
  }),
  ScriptsMainMissing: (failure: ScriptsMainMissing) => ({
    message: `${failure.path} names no file to deploy.`,
    hint: "Set scripts.main in it, or pass the built file.",
  }),
  // An unexpected error: the fixed sentence in text, the system's reason under JSON and --verbose, exit 2.
  DeployFileUnreadable: (failure: DeployFileUnreadable) => ({
    message: failure.reason,
    unexpected: true as const,
  }),
};

/**
 * Deploy code to an Edge Script.
 *
 * Reads the specified file and uploads it as the script code. Publishes
 * the deployment as a live release by default. Use `--skip-publish` to
 * upload code without publishing.
 *
 * A project whose `bunny.jsonc` has a `scripts` section is deployed from
 * it alone: the script is `scripts.id` and the file `scripts.main`, an
 * argument winning over each, and nothing under `.bunny/` is read. Any
 * other project is deployed from its link, and needs the file.
 *
 * A section with a `name` and no `id` names a script to create. With
 * `--force` it is created with a pull zone, its id is written into that
 * `bunny.jsonc`, and the code is deployed to it; without, nothing is
 * created and the command says so.
 *
 * @example
 * ```bash
 * # Deploy and publish
 * bunny scripts deploy dist/index.js
 *
 * # Deploy the script and the file bunny.jsonc names
 * bunny scripts deploy
 *
 * # The same file, to another script
 * bunny scripts deploy --id 12345
 *
 * # Create the script bunny.jsonc names (a name, no id), then deploy
 * bunny scripts deploy --force
 *
 * # Deploy without publishing
 * bunny scripts deploy dist/index.js --skip-publish
 *
 * # Deploy to a specific script
 * bunny scripts deploy dist/index.js 12345
 * ```
 */
export const scriptsDeployCommand = scripts.flow<DeployArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts deploy dist/index.js", "Deploy and publish"],
    ["$0 scripts deploy", "Deploy what bunny.jsonc names"],
    ["$0 scripts deploy --id 12345", "The same file, to another script"],
    [
      "$0 scripts deploy --force",
      "Create the script bunny.jsonc names, then deploy",
    ],
    [
      "$0 scripts deploy dist/index.js --skip-publish",
      "Deploy without publishing",
    ],
    ["$0 scripts deploy dist/index.js 12345", "Deploy to a specific script"],
  ],

  builder: (yargs) =>
    yargs
      .positional(ARG_FILE, {
        type: "string",
        describe: ARG_FILE_DESCRIPTION,
      })
      .positional(ARG_ID, {
        type: "number",
        describe: ARG_ID_DESCRIPTION,
      })
      .option(ARG_SKIP_PUBLISH, {
        type: "boolean",
        describe: ARG_SKIP_PUBLISH_DESCRIPTION,
      })
      .option(ARG_FORCE, {
        alias: ARG_FORCE_ALIAS,
        type: "boolean",
        describe: ARG_FORCE_DESCRIPTION,
      }),

  run: runDeploy,

  json: (result) => result,

  errors: deployErrors,
});

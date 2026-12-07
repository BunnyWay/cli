import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import {
  deployTarget,
  publishLatest,
  resolveScript,
  type ScriptId,
  ScriptRepository,
  scriptIdFrom,
  uploadCode,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { codeOf, look } from "@/core/effect/host/looked.ts";
import { Output } from "@/core/effect/output.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { InvalidScriptId, scripts } from "./family.ts";
import { printLiveAt, zonesOf } from "./live-at.ts";
import {
  mainPath,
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

export interface DeployArgs {
  // Optional, so the parser also takes it as a flag, in every spelling a flag has.
  [ARG_FILE]?: TextFlag;
  [ARG_ID]?: number;
  [ARG_SKIP_PUBLISH]?: boolean;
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

/** The configuration's `main` is there and is not a file: a directory, or something that is never opened, since a pipe would be waited on for ever. What is typed as the argument is left to the read. */
/** The system's codes for "nothing has that name". */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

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
    let id: ScriptId;
    if (target.mode === "link") {
      id = yield* resolveScript(
        target.script.from === "argument"
          ? Option.some(target.script.id)
          : Option.none(),
      );
    } else {
      const { path, here } = target.configuration;
      if (target.script.from === "missing") {
        return yield* Effect.fail(new ScriptsIdMissing({ path }));
      }
      id = target.script.id;
      // Text output shows neither the id nor the file that chose it, and a file further up chooses for every directory below.
      if (!here) {
        yield* output.info(
          target.script.from === "configuration"
            ? `Using ${path} (script ${id})`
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
    yield* requireLogin;

    yield* Progress.step("Uploading code...")(uploadCode(id, code));
    yield* output.success("Code uploaded.");

    const published = !args[ARG_SKIP_PUBLISH];
    if (published) {
      yield* Progress.step("Publishing...")(publishLatest(id));
      yield* output.success("Deployment published.");
    }
    const result = { id, file, published };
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
    hint: "Set scripts.id in it, or pass --id. The linked script is not used beside a scripts section.",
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
      }),

  run: runDeploy,

  json: (result) => result,

  errors: deployErrors,
});

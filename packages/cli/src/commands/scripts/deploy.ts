import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import {
  publishLatest,
  resolveScript,
  ScriptRepository,
  scriptIdFrom,
  uploadCode,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { InvalidScriptId, scripts } from "./define.ts";
import { printLiveAt, zonesOf } from "./live-at.ts";

const COMMAND = "deploy <file> [id]";
const DESCRIPTION = "Deploy code to an Edge Script.";

const ARG_FILE = "file";
const ARG_FILE_DESCRIPTION = "Path to the built file to deploy";
const ARG_ID = "id";
const ARG_ID_DESCRIPTION = "Edge Script ID (uses linked script if omitted)";
const ARG_SKIP_PUBLISH = "skip-publish";
const ARG_SKIP_PUBLISH_DESCRIPTION = "Upload code without publishing";

interface DeployArgs {
  [ARG_FILE]: string;
  [ARG_ID]?: number;
  [ARG_SKIP_PUBLISH]?: boolean;
}

/** The file to deploy is not there. */
class DeployFileMissing extends Data.TaggedError("DeployFileMissing")<{
  /** As given. */
  readonly file: string;
}> {}

/** The file is there and cannot be read: a directory, or one this user may not open. */
class DeployFileUnreadable extends Data.TaggedError("DeployFileUnreadable")<{
  /** The system's own sentence. */
  readonly reason: string;
}> {}

/**
 * Deploy code to an Edge Script.
 *
 * Reads the specified file and uploads it as the script code. Publishes
 * the deployment as a live release by default. Use `--skip-publish` to
 * upload code without publishing.
 *
 * @example
 * ```bash
 * # Deploy and publish
 * bunny scripts deploy dist/index.js
 *
 * # Deploy without publishing
 * bunny scripts deploy dist/index.js --skip-publish
 *
 * # Deploy to a specific script
 * bunny scripts deploy dist/index.js 12345
 * ```
 */
export const scriptsDeployLeaf = toLeaf(
  scripts.nativeFlow<DeployArgs>()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts deploy dist/index.js", "Deploy and publish"],
      [
        "$0 scripts deploy dist/index.js --skip-publish",
        "Deploy without publishing",
      ],
      ["$0 scripts deploy dist/index.js 12345", "Deploy to a specific script"],
    ],

    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const file = args[ARG_FILE];
        const given = args[ARG_ID];
        // The order of the checks is the command's own: the id, then the file, then the login.
        const id = yield* resolveScript(
          given === undefined
            ? Option.none()
            : Option.some(
                yield* Option.match(scriptIdFrom(given), {
                  onSome: Effect.succeed,
                  onNone: () => Effect.fail(new InvalidScriptId({ given })),
                }),
              ),
        );
        // A directory exists, so it passes this check and is refused when it is read.
        const path = resolve(file);
        if (!existsSync(path)) {
          return yield* Effect.fail(new DeployFileMissing({ file }));
        }
        const code = yield* Effect.tryPromise({
          try: () => Bun.file(path).text(),
          catch: (cause) =>
            new DeployFileUnreadable({
              reason: cause instanceof Error ? cause.message : String(cause),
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
      }),

    json: (result) => result,

    errors: {
      DeployFileMissing: (failure) => ({
        message: `File not found: ${failure.file}`,
      }),
      // An unexpected error: the fixed sentence in text, the system's reason under JSON and --verbose, exit 2.
      DeployFileUnreadable: (failure) => ({
        message: failure.reason,
        unexpected: true,
      }),
    },
  }),
  {
    positionals: {
      [ARG_FILE]: {
        ...positional.string(ARG_FILE, ARG_FILE_DESCRIPTION),
        required: true,
      },
      [ARG_ID]: positional.number(ARG_ID, ARG_ID_DESCRIPTION),
    },
    flags: {
      [ARG_SKIP_PUBLISH]: flag.boolean(
        ARG_SKIP_PUBLISH,
        ARG_SKIP_PUBLISH_DESCRIPTION,
      ),
    },
  },
);

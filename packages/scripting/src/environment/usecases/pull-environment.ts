import {
  type ProjectConfig,
  ProjectDirectory,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { pulledEnvRoot } from "../../project/usecases/project-link.ts";
import type { ScriptVariable } from "../../script/domain/script.ts";
import { envFileText } from "../domain/env-entry.ts";

/** The file a pull writes, in the project's state directory. */
export const PULLED_ENV_FILE = ".env";

/** Where a pull would write, and whether a file is already there: the directory of the file the run was given, else beside the nearest link. Reads nothing but that. */
export const pulledEnvFile: Effect.Effect<
  { readonly path: string; readonly exists: boolean },
  never,
  ProjectConfig | ProjectDirectory
> = Effect.gen(function* () {
  const directory = yield* ProjectDirectory;
  const root = yield* pulledEnvRoot;
  // Something that is there and cannot be read is there: the question is whether a pull would replace anything.
  const exists = yield* directory.read(root, PULLED_ENV_FILE).pipe(
    Effect.map(Option.isSome),
    Effect.catchTag("ProjectFileUnavailable", () => Effect.succeed(true)),
  );
  return { path: directory.pathOf(root, PULLED_ENV_FILE), exists };
});

/**
 * Write a script's variables in the directory of the file the run was
 * given, else beside the project's link, readable by its owner only,
 * replacing what is there. Resolves with the path written. With
 * no variable there is nothing to pull: nothing is written, a file already
 * there is left as it is, and the answer is none.
 */
export const pullEnvironment = (
  variables: ReadonlyArray<ScriptVariable>,
): Effect.Effect<
  Option.Option<string>,
  UnsafeProjectPath | ProjectFileUnavailable,
  ProjectConfig | ProjectDirectory
> =>
  Effect.gen(function* () {
    if (variables.length === 0) return Option.none();
    const directory = yield* ProjectDirectory;
    const root = yield* pulledEnvRoot;
    return Option.some(
      yield* directory.write(root, PULLED_ENV_FILE, envFileText(variables)),
    );
  });

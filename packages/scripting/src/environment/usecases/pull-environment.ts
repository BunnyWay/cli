import {
  ProjectDirectory,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { SCRIPT_LINK_FILE } from "../../project/domain/link.ts";
import type { ScriptVariable } from "../../script/domain/script.ts";
import { envFileText } from "../domain/env-entry.ts";

/** The file a pull writes, in the project's state directory. */
export const PULLED_ENV_FILE = ".env";

/** Where a pull would write, and whether a file is already there. Reads nothing but that. */
export const pulledEnvFile: Effect.Effect<
  { readonly path: string; readonly exists: boolean },
  never,
  ProjectDirectory
> = Effect.gen(function* () {
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  const held = yield* directory.read(root, PULLED_ENV_FILE);
  return {
    path: directory.pathOf(root, PULLED_ENV_FILE),
    exists: Option.isSome(held),
  };
});

/**
 * Write a script's variables beside the project's link, readable by its
 * owner only, replacing what is there. Resolves with the path written. With
 * no variable there is nothing to pull: nothing is written, a file already
 * there is left as it is, and the answer is none.
 */
export const pullEnvironment = (
  variables: ReadonlyArray<ScriptVariable>,
): Effect.Effect<Option.Option<string>, UnsafeProjectPath, ProjectDirectory> =>
  Effect.gen(function* () {
    if (variables.length === 0) return Option.none();
    const directory = yield* ProjectDirectory;
    const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
    return Option.some(
      yield* directory.write(root, PULLED_ENV_FILE, envFileText(variables)),
    );
  });

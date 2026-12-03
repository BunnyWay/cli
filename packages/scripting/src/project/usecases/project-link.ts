import {
  ProjectDirectory,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import type {
  CreatableKind,
  ScriptId,
  ScriptSummary,
} from "../../script/domain/script.ts";
import {
  linkedScriptId,
  linkFileFor,
  linkFileForKind,
  NoLinkedScript,
  SCRIPT_LINK_FILE,
} from "../domain/link.ts";
import { type FetchedProject, spent } from "../domain/scaffold.ts";

/** The script the working directory, or a directory above it, is linked to. */
export const linkedScript: Effect.Effect<
  Option.Option<ScriptId>,
  ProjectFileUnavailable,
  ProjectDirectory
> = Effect.gen(function* () {
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  const text = yield* directory.read(root, SCRIPT_LINK_FILE);
  return Option.flatMap(text, linkedScriptId);
});

/** The text of the link file of the working directory, or of a directory above it; none when there is no such file. */
export const linkFileText: Effect.Effect<
  Option.Option<string>,
  ProjectFileUnavailable,
  ProjectDirectory
> = Effect.gen(function* () {
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  return yield* directory.read(root, SCRIPT_LINK_FILE);
});

/**
 * Which script a command means: the id it was given, else the one the
 * directory is linked to.
 */
export const resolveScript = (
  given: Option.Option<ScriptId>,
): Effect.Effect<
  ScriptId,
  NoLinkedScript | ProjectFileUnavailable,
  ProjectDirectory
> =>
  Option.match(given, {
    onSome: Effect.succeed,
    onNone: () =>
      Effect.flatMap(
        linkedScript,
        Option.match({
          onSome: Effect.succeed,
          onNone: () => Effect.fail(new NoLinkedScript()),
        }),
      ),
  });

/**
 * Link the project to a script: the project that already has a link file,
 * else the working directory.
 */
export const linkDirectory = (
  script: ScriptSummary,
): Effect.Effect<
  void,
  UnsafeProjectPath | ProjectFileUnavailable,
  ProjectDirectory
> =>
  Effect.gen(function* () {
    const directory = yield* ProjectDirectory;
    const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
    yield* directory.write(root, SCRIPT_LINK_FILE, linkFileFor(script));
  });

/**
 * Write a new project's link file with the kind alone, before any script
 * exists. The file is replaced whole: an id a template shipped in its own
 * link file does not survive.
 */
export const rememberKindAt = (
  project: FetchedProject,
  kind: CreatableKind,
): Effect.Effect<
  void,
  UnsafeProjectPath | ProjectFileUnavailable,
  ProjectDirectory
> =>
  Effect.flatMap(ProjectDirectory, (directory) =>
    Effect.asVoid(
      directory.write(
        spent(project).directory,
        SCRIPT_LINK_FILE,
        linkFileForKind(kind),
      ),
    ),
  );

/** Link a new project to the script made for it, replacing its link file whole. */
export const linkDirectoryAt = (
  project: FetchedProject,
  script: ScriptSummary,
): Effect.Effect<
  void,
  UnsafeProjectPath | ProjectFileUnavailable,
  ProjectDirectory
> =>
  Effect.flatMap(ProjectDirectory, (directory) =>
    Effect.asVoid(
      directory.write(
        spent(project).directory,
        SCRIPT_LINK_FILE,
        linkFileFor(script),
      ),
    ),
  );

import {
  ProjectDirectory,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import type { ScriptId, ScriptSummary } from "../../script/domain/script.ts";
import {
  linkedScriptId,
  linkFileFor,
  SCRIPT_LINK_FILE,
} from "../domain/link.ts";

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

/**
 * The link file of the working directory, or of a directory above it: its
 * text, none when there is no such file, the path it has, or would have
 * in the working directory, and the directory it belongs to (the working
 * directory when there is none). One search and one read.
 */
export const nearestLinkFile: Effect.Effect<
  {
    readonly root: string;
    readonly path: string;
    readonly text: Option.Option<string>;
  },
  ProjectFileUnavailable,
  ProjectDirectory
> = Effect.gen(function* () {
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  return {
    root,
    path: directory.pathOf(root, SCRIPT_LINK_FILE),
    text: yield* directory.read(root, SCRIPT_LINK_FILE),
  };
});

/** The text of the link file of the working directory, or of a directory above it; none when there is no such file. */
export const linkFileText: Effect.Effect<
  Option.Option<string>,
  ProjectFileUnavailable,
  ProjectDirectory
> = Effect.map(nearestLinkFile, (link) => link.text);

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

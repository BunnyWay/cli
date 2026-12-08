import {
  ProjectConfig,
  ProjectDirectory,
  type ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import { linkedScriptId, SCRIPT_LINK_FILE } from "../domain/link.ts";

/**
 * Whether a link file counts for this run: not when the run was given its
 * configuration file, which is then the only file of the project read. The
 * one place that rule is stated: every reader of a link asks this first,
 * and reads nothing when it is false.
 */
export const linksCounted: Effect.Effect<boolean, never, ProjectConfig> =
  Effect.flatMap(ProjectConfig, (config) =>
    Effect.map(config.runFile(), (run) => !run.given),
  );

/**
 * The directory the project's state is in, for what a pull writes: the
 * directory of the file the run was given, else the one the nearest link
 * file is in (the working directory when there is none).
 */
export const pulledEnvRoot: Effect.Effect<
  string,
  never,
  ProjectConfig | ProjectDirectory
> = Effect.gen(function* () {
  const run = yield* Effect.flatMap(ProjectConfig, (config) =>
    config.runFile(),
  );
  if (run.given) return run.directory;
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  return root;
});

/** The script the working directory, or a directory above it, is linked to; none when links do not count for this run, and nothing is read then. */
export const linkedScript: Effect.Effect<
  Option.Option<ScriptId>,
  ProjectFileUnavailable,
  ProjectConfig | ProjectDirectory
> = Effect.gen(function* () {
  if (!(yield* linksCounted)) return Option.none();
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
 *
 * None when links do not count for this run: then nothing is searched or
 * read, and no path is made up.
 */
export const nearestLinkFile: Effect.Effect<
  Option.Option<{
    readonly root: string;
    readonly path: string;
    readonly text: Option.Option<string>;
  }>,
  ProjectFileUnavailable,
  ProjectConfig | ProjectDirectory
> = Effect.gen(function* () {
  if (!(yield* linksCounted)) return Option.none();
  const directory = yield* ProjectDirectory;
  const { root } = yield* directory.locate(SCRIPT_LINK_FILE);
  return Option.some({
    root,
    path: directory.pathOf(root, SCRIPT_LINK_FILE),
    text: yield* directory.read(root, SCRIPT_LINK_FILE),
  });
});

/** The text of the link file of the working directory, or of a directory above it; none when there is no such file, or when links do not count for this run. */
export const linkFileText: Effect.Effect<
  Option.Option<string>,
  ProjectFileUnavailable,
  ProjectConfig | ProjectDirectory
> = Effect.map(nearestLinkFile, (link) =>
  Option.flatMap(link, (found) => found.text),
);

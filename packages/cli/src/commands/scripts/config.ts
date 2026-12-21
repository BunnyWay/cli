import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { type ScriptsConfig, ScriptsConfigSchema } from "@bunny.net/config";
import {
  type ParseError,
  parse,
  printParseErrorCode,
  stripComments,
} from "jsonc-parser";
import { CONFIG_FILENAME, configPath } from "@/core/bunny-config.ts";
import { UserError } from "@/core/errors.ts";
import { loadManifest, manifestDir } from "@/core/manifest.ts";
import { SCRIPT_MANIFEST } from "./constants.ts";

/** A `bunny.jsonc` with a `scripts` block, as the scripts commands read it. */
export interface ScriptsProject {
  /** The file that was read. */
  path: string;
  /** The directory holding the file; paths in the block resolve against it. */
  root: string;
  /** The validated block; empty when the file named with `--config` has none. */
  config: ScriptsConfig;
}

/** A path as messages print it: relative to the working directory. */
export function displayPath(path: string): string {
  return relative(process.cwd(), path) || path;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The line and column (from 1) of an offset in a text. */
function positionOf(text: string, offset: number): string {
  const before = text.slice(0, offset).split("\n");
  return `line ${before.length}, column ${(before.at(-1)?.length ?? 0) + 1}`;
}

/**
 * Read the `scripts` block of the project's configuration file: the file
 * `--config` names, else the nearest `bunny.jsonc` (the working directory,
 * then each directory above it).
 *
 * Answers null when there is no such file, or when the nearest `bunny.jsonc`
 * has no `scripts` block (an apps-only or sites-only file). A file named with
 * `--config` must exist, and one with no block reads as an empty block. A
 * file that does not parse, or a block that is not valid, stops the command.
 */
export function loadScriptsProject(
  explicitPath?: string,
): ScriptsProject | null {
  const path = explicitPath ? resolve(explicitPath) : configPath();
  if (!existsSync(path)) {
    if (explicitPath) {
      throw new UserError(`${displayPath(path)} does not exist.`);
    }
    return null;
  }

  const text = readFileSync(path, "utf-8");
  const root = dirname(path);
  // A blank file (white space and comments) holds no block.
  if (stripComments(text).trim() === "") {
    return explicitPath ? { path, root, config: {} } : null;
  }

  const errors: ParseError[] = [];
  const data: unknown = parse(text, errors, { allowTrailingComma: true });
  const [error] = errors;
  if (error) {
    throw new UserError(
      `${displayPath(path)} is not valid JSONC.`,
      `${printParseErrorCode(error.error)} at ${positionOf(text, error.offset)}.`,
    );
  }

  if (!isPlainObject(data)) {
    throw new UserError(`${displayPath(path)} does not hold a JSON object.`);
  }
  if (data.scripts === undefined) {
    return explicitPath ? { path, root, config: {} } : null;
  }

  const parsed = ScriptsConfigSchema.safeParse(data.scripts);
  if (!parsed.success) {
    throw new UserError(
      `Invalid \`scripts\` block in ${displayPath(path)}.`,
      parsed.error.issues
        .map(
          (issue) =>
            `${["scripts", ...issue.path].join(".")}: ${issue.message}`,
        )
        .join("\n"),
    );
  }
  return { path, root, config: parsed.data };
}

/** The script `.bunny/script.json` links, and the file's path. */
function linkedScript(): { id: number; path: string } | null {
  const id = loadManifest(SCRIPT_MANIFEST).id;
  if (!id) return null;
  return { id, path: join(manifestDir(SCRIPT_MANIFEST), SCRIPT_MANIFEST) };
}

function conflictError(
  project: ScriptsProject,
  id: number,
  link: { id: number; path: string },
): UserError {
  const file = displayPath(project.path);
  const linkFile = displayPath(link.path);
  return new UserError(
    `${file} names script ${id} (scripts.id) and ${linkFile} links script ${link.id}; using both is not supported yet.`,
    `Remove one: delete ${linkFile}, or remove scripts.id from ${file}.`,
  );
}

/**
 * The script a command acts on, when something names one.
 *
 * 1. The id typed. With no `--config`, nothing is read.
 * 2. With `--config`, that file's `scripts.id`; `.bunny/script.json` is not
 *    read. A file that names no script stops the command.
 * 3. Otherwise `scripts.id` of the nearest `bunny.jsonc`, or the script
 *    `.bunny/script.json` links. When both name a script the command stops:
 *    using both is not supported.
 *
 * Answers undefined when nothing names a script, for the caller to fail or
 * to offer its picker.
 */
export function findScriptId(
  id: number | undefined,
  explicitPath?: string,
): number | undefined {
  if (id && !explicitPath) return id;

  const project = loadScriptsProject(explicitPath);
  if (id) return id;

  if (explicitPath && project) {
    if (project.config.id) return project.config.id;
    const file = displayPath(project.path);
    throw new UserError(
      `${file} names no script.`,
      `Set scripts.id in ${file}, or pass an ID explicitly.`,
    );
  }

  const fromFile = project?.config.id;
  const link = linkedScript();
  if (project && fromFile && link) throw conflictError(project, fromFile, link);
  return fromFile ?? link?.id;
}

/** Like {@link findScriptId}, failing when nothing names a script. */
export function resolveScriptId(
  id: number | undefined,
  explicitPath?: string,
): number {
  const found = findScriptId(id, explicitPath);
  if (found) return found;
  throw new UserError(
    "No script ID provided and no linked script found.",
    `Run \`bunny scripts link\`, set scripts.id in ${CONFIG_FILENAME}, or pass an ID explicitly.`,
  );
}

/**
 * Refuse to write `.bunny/script.json` where the nearest `bunny.jsonc`
 * already names a script: the next command would find both and stop.
 * `alternative` is another way out, added to the hint.
 */
export function assertCanLink(alternative?: string): void {
  const project = loadScriptsProject();
  const id = project?.config.id;
  if (!project || !id) return;
  const file = displayPath(project.path);
  throw new UserError(
    `${file} names script ${id} (scripts.id); linking this directory as well is not supported yet.`,
    `Remove scripts.id from ${file} to link another script${alternative ? `, or ${alternative}` : ""}.`,
  );
}

/** The file `deploy` uploads: its absolute path, and the path as given or as `scripts.main` resolves from the working directory. */
export interface DeployFile {
  absPath: string;
  file: string;
}

/**
 * The file to deploy: the argument, resolved against the working directory,
 * else `scripts.main`, resolved against the directory of `bunny.jsonc`.
 */
export function resolveDeployFile(
  fileArg: string | undefined,
  project: ScriptsProject | null,
): DeployFile {
  if (fileArg) {
    const absPath = resolve(fileArg);
    if (!existsSync(absPath)) throw new UserError(`File not found: ${fileArg}`);
    return { absPath, file: fileArg };
  }

  const main = project?.config.main;
  if (!project || !main) {
    throw new UserError(
      "No file to deploy.",
      `Pass a file, or set scripts.main in ${project ? displayPath(project.path) : CONFIG_FILENAME}.`,
    );
  }

  const absPath = resolve(project.root, main);
  const where = `scripts.main in ${displayPath(project.path)} names ${main}`;
  if (!existsSync(absPath)) {
    throw new UserError(`${where}, which does not exist.`);
  }
  if (!statSync(absPath).isFile()) {
    throw new UserError(`${where}, which is not a file.`);
  }
  return { absPath, file: displayPath(absPath) };
}

/**
 * The directory `env pull` writes `.env` into: `.bunny/` beside the
 * project's `bunny.jsonc` when it has a `scripts` block, else the directory
 * of the linked script's `.bunny/`. As in {@link findScriptId}, an id typed
 * without `--config` reads no file, so it is always the latter.
 */
export function envDirectory(
  id: number | undefined,
  explicitPath?: string,
): string {
  if (id && !explicitPath) return manifestDir(SCRIPT_MANIFEST);
  const project = loadScriptsProject(explicitPath);
  if (project) return join(project.root, ".bunny");
  return manifestDir(SCRIPT_MANIFEST);
}

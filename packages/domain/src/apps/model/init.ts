/**
 * `apps init`'s pure half: Dockerfiles from the overlay's data, and what it set up.
 */
import { Schema } from "effect";
import { AppId } from "../../kernel/ids.ts";

/** A file the project has, and maybe a regular expression (multi-line) its text matches. */
const FileMatch = Schema.Struct({ file: Schema.String, contains: Schema.optionalKey(Schema.String) });

const DockerfileVar = Schema.Struct({
  cases: Schema.optionalKey(Schema.Array(Schema.Struct({ ...FileMatch.fields, value: Schema.String }))),
  capture: Schema.optionalKey(Schema.Array(Schema.Struct({ file: Schema.String, contains: Schema.String }))),
  stem: Schema.optionalKey(Schema.String),
  otherwise: Schema.String,
});
type DockerfileVar = typeof DockerfileVar.Type;

/** One language `apps init` writes a Dockerfile for: generator/overlay/content/apps/dockerfiles, through the action's `args`. */
export const DockerfileLanguage = Schema.Struct({
  key: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  port: Schema.Int,
  detect: Schema.Array(FileMatch),
  requires: Schema.optionalKey(Schema.Array(FileMatch)),
  name: Schema.optionalKey(DockerfileVar),
  vars: Schema.optionalKey(Schema.Record(Schema.String, DockerfileVar)),
  ignore: Schema.Array(Schema.String),
  dockerfile: Schema.Array(Schema.String),
});
export type DockerfileLanguage = typeof DockerfileLanguage.Type;

export const DockerfileArgs = Schema.Struct({ languages: Schema.Array(DockerfileLanguage) });

/**
 * What detection reads of a project, read once before it runs: the text of
 * each file the languages name (missing ones absent), and the names in each
 * directory a `*` pattern looks in.
 */
export interface ProjectFiles {
  readonly files: ReadonlyMap<string, string>;
  readonly dirs: ReadonlyMap<string, ReadonlyArray<string>>;
}

const splitPattern = (pattern: string) => {
  const at = pattern.lastIndexOf("/");
  return at < 0 ? { dir: ".", base: pattern } : { dir: pattern.slice(0, at), base: pattern.slice(at + 1) };
};

const globRegex = (base: string) =>
  new RegExp(`^${base.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`);

/** The paths in `names` (a directory's) that a `*` pattern fits. */
export const fitting = (pattern: string, names: ReadonlyArray<string>) => {
  const { dir, base } = splitPattern(pattern);
  const fits = globRegex(base);
  return names.filter((name) => fits.test(name)).map((name) => (dir === "." ? name : `${dir}/${name}`));
};

/** The files a pattern names: itself, or with `*`, what its directory holds that fits. */
const filesFor = (project: ProjectFiles, pattern: string) => {
  if (!pattern.includes("*")) return project.files.has(pattern) ? [pattern] : [];
  return fitting(pattern, project.dirs.get(splitPattern(pattern).dir) ?? []).filter((path) => project.files.has(path));
};

/** Every path the languages read, and every directory a pattern lists: what a use case reads first. */
export const projectReads = (languages: ReadonlyArray<DockerfileLanguage>) => {
  const patterns = new Set<string>();
  const vars = (each: DockerfileVar | undefined) => {
    for (const match of [...(each?.cases ?? []), ...(each?.capture ?? [])]) patterns.add(match.file);
    if (each?.stem) patterns.add(each.stem);
  };
  for (const language of languages) {
    for (const match of [...language.detect, ...(language.requires ?? [])]) patterns.add(match.file);
    vars(language.name);
    for (const each of Object.values(language.vars ?? {})) vars(each);
  }
  return {
    files: [...patterns].filter((pattern) => !pattern.includes("*")),
    dirs: [...new Set([...patterns].filter((pattern) => pattern.includes("*")).map((p) => splitPattern(p).dir))],
    patterns: [...patterns].filter((pattern) => pattern.includes("*")),
  };
};

/** The project files the match holds for, in order. */
const holding = (project: ProjectFiles, match: { readonly file: string; readonly contains?: string | undefined }) =>
  filesFor(project, match.file).filter(
    (path) => match.contains === undefined || new RegExp(match.contains, "m").test(project.files.get(path) ?? ""),
  );

const PLACEHOLDER = /\{\{(#?)([A-Za-z][A-Za-z0-9_]*)\}\}/g;

/** `text` with each `{{name}}` from `values`; the names it uses that aren't there, in `unknown`. */
const fill = (text: string, values: Readonly<Record<string, string>>, unknown: Set<string>) =>
  text.replace(PLACEHOLDER, (whole, conditional: string, name: string) => {
    if (conditional) return whole;
    if (!(name in values)) {
      unknown.add(name);
      return "";
    }
    return values[name] as string;
  });

const resolveVar = (
  project: ProjectFiles,
  each: DockerfileVar,
  values: Readonly<Record<string, string>>,
  unknown: Set<string>,
) => {
  const found =
    each.cases?.find((match) => holding(project, match).length > 0)?.value ??
    each.capture
      ?.flatMap((match) =>
        holding(project, match).map(
          (path) => (project.files.get(path) ?? "").match(new RegExp(match.contains, "m"))?.[1],
        ),
      )
      .find((value) => value !== undefined) ??
    (each.stem
      ? filesFor(project, each.stem)[0]
          ?.split("/")
          .pop()
          ?.replace(/\.[^.]*$/, "")
      : undefined) ??
    each.otherwise;
  return fill(found, values, unknown);
};

/** The first language whose `detect` and `requires` the project holds, in the order the data lists them. */
export const detectLanguage = (languages: ReadonlyArray<DockerfileLanguage>, project: ProjectFiles) =>
  languages.find(
    (language) =>
      language.detect.some((match) => holding(project, match).length > 0) &&
      (language.requires ?? []).every((match) => holding(project, match).length > 0),
  );

/** How every generated Dockerfile starts, so a failed build can tell, and people know it's theirs to edit. */
export const GENERATED_HEADER = "# Generated by the bunny CLI";

/**
 * The language's Dockerfile for this project, served on `port`: its lines
 * filled in, a `{{#x}}` line kept only when `x` isn't empty. `unknown`
 * names placeholders the language doesn't declare (a mistake in the data,
 * which the tests fail on).
 */
export const renderDockerfile = (language: DockerfileLanguage, project: ProjectFiles, port: number) => {
  const unknown = new Set<string>();
  const values: Record<string, string> = { port: String(port), label: language.label };
  for (const [name, each] of Object.entries(language.vars ?? {}))
    values[name] = resolveVar(project, each, values, unknown);
  const lines = language.dockerfile.flatMap((line) => {
    const condition = line.match(/^\{\{#([A-Za-z][A-Za-z0-9_]*)\}\}/);
    if (condition) {
      const name = condition[1] as string;
      if (!(name in values)) unknown.add(name);
      if (!values[name]) return [];
    }
    const filled = fill(condition ? line.slice(condition[0].length) : line, values, unknown);
    // A line that was one var, now empty, goes; a var may also hold several lines.
    return line.trim() !== "" && filled.trim() === "" ? [] : filled.split("\n");
  });
  const text = [
    `${GENERATED_HEADER} for ${language.label}. Edit freely: deploys build this file as-is.`,
    "# It covers common setups only: check the build, the port and the start command.",
    ...lines,
  ].join("\n");
  return { text: `${text}\n`, unknown: [...unknown] };
};

/** The app's name from the project's manifest, if the language says where. */
export const projectNameOf = (language: DockerfileLanguage, project: ProjectFiles) =>
  language.name ? resolveVar(project, language.name, {}, new Set()) || undefined : undefined;

/** Never in an image: `.env` files (`bunny apps env` sets variables at run time) and bunny's own config. */
const PRIVATE = [".env", ".env.*", "bunny.jsonc"];

/**
 * The `.dockerignore` to write: a new one for the language, or the one
 * there with whichever private entries it lacks added. `undefined` when the
 * one there covers them.
 */
export const dockerignore = (language: DockerfileLanguage, existing: string | undefined) => {
  if (existing === undefined) {
    return `${["# Generated by the bunny CLI.", ".git", ...PRIVATE, "!.env.example", "Dockerfile", ".dockerignore", ...language.ignore].join("\n")}\n`;
  }
  const have = new Set(existing.split("\n").map((line) => line.trim()));
  const missing = PRIVATE.filter((line) => !have.has(line));
  if (missing.length === 0) return undefined;
  // `.env.*` would hide the example too, which is safe to ship.
  if (missing.includes(".env.*")) missing.push("!.env.example");
  return `${existing.trimEnd()}\n\n# Added by the bunny CLI: keep secrets and bunny config out of the image.\n${missing.join("\n")}\n`;
};

/** The ports a Dockerfile `EXPOSE`s, in order: what a container's `port` is when nothing else says. */
export const exposedPorts = (dockerfile: string) =>
  [...dockerfile.matchAll(/^\s*EXPOSE\s+(.+)$/gim)].flatMap((match) =>
    (match[1] ?? "")
      .split(/\s+/)
      .map((word) => Number.parseInt(word, 10))
      .filter((port) => Number.isInteger(port) && port > 0 && port < 65536),
  );

/** An app's name from any text: what the API takes (letters, digits, spaces, '-'). */
export const appNameFrom = (text: string) =>
  text
    .replace(/[^A-Za-z0-9 -]+/g, "-")
    .replace(/^[- ]+|[- ]+$/g, "")
    .slice(0, 50);

/** A container's name from an app's: lowercase letters, digits and '-'. */
export const containerNameFrom = (app: string) =>
  app
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "app";

/** What `apps init` set up: the bunny.jsonc entry, the files it wrote, and the app when `--deploy` made one. */
export const AppInit = Schema.Struct({
  /** The app's id, once `--deploy` has made it. */
  id: Schema.optionalKey(AppId),
  /** The app's name, and its entry's key in bunny.jsonc's `apps`. */
  name: Schema.NonEmptyString,
  container: Schema.NonEmptyString,
  /** Built from a Dockerfile here, or a prebuilt image. */
  source: Schema.Literals(["build", "image"]),
  image: Schema.optionalKey(Schema.String),
  dockerfile: Schema.optionalKey(Schema.String),
  /** The language a Dockerfile was generated for. */
  language: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.Int),
  /** Files written: bunny.jsonc, and a generated Dockerfile and .dockerignore. */
  wrote: Schema.Array(Schema.String),
  /** Where it answers, once deployed. */
  url: Schema.optionalKey(Schema.String),
  /** What to do next. */
  next: Schema.Array(Schema.String),
});
export type AppInit = typeof AppInit.Type;

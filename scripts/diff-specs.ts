/**
 * Breaking changes between two versions of a spec.
 *
 *   pnpm diff:specs <old> <new> [--format markdown] [--all]
 *   pnpm diff:specs main:specs/core.json specs/core.json     # git ref:path works too
 *
 * Runs oasdiff (https://github.com/oasdiff/oasdiff), which isn't on npm, so it
 * is found in this order: $OASDIFF_BIN, `oasdiff` on PATH, then Docker
 * (tufin/oasdiff). Install it with `brew install oasdiff` or
 * `go install github.com/oasdiff/oasdiff@latest`.
 *
 * Without any of them it falls back to a small built-in check (removed
 * operations, removed or renamed fields, new required inputs, changed types)
 * and says so. The fallback is a safety net, not a replacement: oasdiff knows
 * a few hundred kinds of change.
 *
 * Exits 1 when there is a breaking change, so a spec PR fails until the CLI
 * team has reviewed it. `--all` prints the full changelog instead.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const [base, revision] = args.filter((arg) => !arg.startsWith("--"));
const format = args.includes("--format") ? args[args.indexOf("--format") + 1] : "text";
const all = args.includes("--all");

if (!base || !revision) {
  console.error("Usage: pnpm diff:specs <old> <new> [--format text|markdown|json|githubactions] [--all]");
  console.error("       <old> and <new> are files, URLs, or git ref:path (main:specs/core.json).");
  process.exit(2);
}

const works = (command: string, argv: string[]) => spawnSync(command, argv, { stdio: "ignore" }).status === 0;

const isGitRef = (spec: string) => /^[^/:]+:[^/]/.test(spec) && !/^https?:/.test(spec) && !/^[A-Za-z]:\\/.test(spec);

/** Docker can't see git refs or paths outside the mount, so materialise both inputs in one temp dir. */
const materialise = (spec: string, dir: string, name: string) => {
  if (/^https?:/.test(spec)) return spec;
  const content = isGitRef(spec)
    ? execFileSync("git", ["show", spec], { encoding: "utf8" })
    : readFileSync(spec, "utf8");
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
};

const oasdiffArgs = (from: string, to: string) =>
  all ? ["changelog", from, to, "--format", format] : ["breaking", from, to, "--format", format, "--fail-on", "ERR"];

const binary = process.env.OASDIFF_BIN ?? (works("oasdiff", ["--version"]) ? "oasdiff" : undefined);

if (binary) {
  const result = spawnSync(binary, oasdiffArgs(base, revision), { stdio: "inherit" });
  process.exit(result.status ?? 2);
}

if (works("docker", ["info"])) {
  const dir = mkdtempSync(join(tmpdir(), "diff-specs-"));
  const from = materialise(base, dir, `base${base.endsWith(".yaml") || base.endsWith(".yml") ? ".yaml" : ".json"}`);
  const to = materialise(
    revision,
    dir,
    `revision${revision.endsWith(".yaml") || revision.endsWith(".yml") ? ".yaml" : ".json"}`,
  );
  const inContainer = (path: string) => (/^https?:/.test(path) ? path : `/specs/${path.slice(dir.length + 1)}`);
  console.error("oasdiff not installed; running it with Docker (tufin/oasdiff).");
  const result = spawnSync(
    "docker",
    ["run", "--rm", "-v", `${dir}:/specs:ro`, "tufin/oasdiff", ...oasdiffArgs(inContainer(from), inContainer(to))],
    { stdio: "inherit" },
  );
  process.exit(result.status ?? 2);
}

// --- Fallback -------------------------------------------------------------

console.error(
  "oasdiff not found (install: brew install oasdiff, or go install github.com/oasdiff/oasdiff@latest; or start Docker).\n" +
    `Running the built-in check, which knows far fewer kinds of change${all ? " and has no changelog (--all is ignored)" : ""}.\n`,
);

type Json = Record<string, unknown>;
const load = (spec: string): Json => {
  if (/^https?:/.test(spec)) throw new Error("The built-in check reads files and git refs, not URLs.");
  return JSON.parse(
    isGitRef(spec) ? execFileSync("git", ["show", spec], { encoding: "utf8" }) : readFileSync(resolve(spec), "utf8"),
  );
};

const oldSpec = load(base);
const newSpec = load(revision);
const METHODS = ["get", "put", "post", "delete", "patch"];

const deref = (spec: Json, schema: unknown, seen = new Set<string>()): Json => {
  if (!schema || typeof schema !== "object") return {};
  const ref = (schema as Json).$ref;
  if (typeof ref !== "string") return schema as Json;
  if (seen.has(ref)) return {};
  seen.add(ref);
  const target = ref
    .replace(/^#\//, "")
    .split("/")
    .reduce<unknown>((node, key) => (node as Json | undefined)?.[key], spec);
  return deref(spec, target, seen);
};

/** Flattens a schema to `a.b[].c` → type, with the required set alongside. */
const flatten = (
  spec: Json,
  schema: unknown,
  prefix = "",
  out = new Map<string, { type: string; required: boolean }>(),
  depth = 0,
) => {
  const node = deref(spec, schema);
  if (depth > 6) return out;
  const branches = ["allOf", "oneOf", "anyOf"].flatMap((key) =>
    Array.isArray(node[key]) ? (node[key] as unknown[]) : [],
  );
  for (const branch of branches) flatten(spec, branch, prefix, out, depth + 1);
  if (node.type === "array") flatten(spec, node.items, `${prefix}[]`, out, depth + 1);
  const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
  for (const [name, property] of Object.entries((node.properties as Json | undefined) ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    const resolved = deref(spec, property);
    out.set(path, {
      type: String(resolved.type ?? (resolved.oneOf || resolved.allOf ? "object" : "any")),
      required: required.has(name),
    });
    flatten(spec, property, path, out, depth + 1);
  }
  return out;
};

const operations = (spec: Json) => {
  const map = new Map<string, Json>();
  for (const [path, item] of Object.entries((spec.paths as Record<string, Json> | undefined) ?? {})) {
    for (const method of METHODS) {
      if (item[method]) map.set(`${method.toUpperCase()} ${path}`, item[method] as Json);
    }
  }
  return map;
};
const jsonSchema = (holder: unknown) =>
  (holder as { content?: Record<string, { schema?: unknown }> } | undefined)?.content?.["application/json"]?.schema;
const bodyOf = (spec: Json, operation: Json) => flatten(spec, jsonSchema(operation.requestBody));
const responseOf = (spec: Json, operation: Json) => {
  const responses = (operation.responses as Record<string, unknown> | undefined) ?? {};
  return flatten(spec, jsonSchema(responses["200"] ?? responses["201"]));
};
const paramsOf = (operation: Json) =>
  new Map(
    ((operation.parameters as Json[] | undefined) ?? []).map((param) => [
      `${param.in} ${param.name}`,
      param.required === true,
    ]),
  );

const changes: string[] = [];
const before = operations(oldSpec);
const after = operations(newSpec);
for (const [key, operation] of before) {
  const next = after.get(key);
  const id = `${key} (${operation.operationId ?? "no operationId"})`;
  if (!next) {
    changes.push(`${id}: operation removed`);
    continue;
  }
  if (operation.operationId !== next.operationId) {
    changes.push(`${id}: operationId changed to ${next.operationId} (SDK method names change)`);
  }
  const oldParams = paramsOf(operation);
  for (const [param, required] of paramsOf(next)) {
    if (!oldParams.has(param) && required) changes.push(`${id}: new required parameter ${param}`);
    if (oldParams.get(param) === false && required) changes.push(`${id}: parameter ${param} became required`);
  }
  for (const param of oldParams.keys()) {
    if (!paramsOf(next).has(param)) changes.push(`${id}: parameter ${param} removed`);
  }
  const oldBody = bodyOf(oldSpec, operation);
  const newBody = bodyOf(newSpec, next);
  for (const [field, meta] of oldBody) {
    const now = newBody.get(field);
    if (!now) changes.push(`${id}: request field ${field} removed or renamed`);
    else if (now.type !== meta.type)
      changes.push(`${id}: request field ${field} changed type ${meta.type} → ${now.type}`);
  }
  for (const [field, meta] of newBody) {
    if (meta.required && !oldBody.get(field)?.required) changes.push(`${id}: request field ${field} is now required`);
  }
  const oldResponse = responseOf(oldSpec, operation);
  const newResponse = responseOf(newSpec, next);
  for (const [field, meta] of oldResponse) {
    const now = newResponse.get(field);
    if (!now) changes.push(`${id}: response field ${field} removed or renamed`);
    else if (now.type !== meta.type)
      changes.push(`${id}: response field ${field} changed type ${meta.type} → ${now.type}`);
  }
}

if (changes.length === 0) {
  console.log("No breaking changes found by the built-in check.");
} else {
  console.log(`${changes.length} breaking change(s) (built-in check):\n`);
  for (const change of changes) console.log(`- ${change}`);
}
process.exitCode = changes.length > 0 ? 1 : 0;

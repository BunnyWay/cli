/**
 * Generates the command catalogue from each API's spec and the overlay files in `catalogue/overlay/`.
 *
 *   bun packages/cli/scripts/generate-catalogue.ts           # write
 *   bun packages/cli/scripts/generate-catalogue.ts --check   # fail if the committed files are stale
 *
 * Writes `src/generated/catalogue/`: one JSON slice per family, an index the
 * root reads at startup, and `operations.ts`, which maps each command to its
 * typed client method so a renamed method fails `tsc`.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { secretFields } from "../catalogue/overlay/shared.ts";
import type { ApiName, Dx, Overlay } from "../catalogue/overlay/types.ts";
import type {
  BodyMeta,
  CommandMeta,
  EnumMeta,
  FamilyIndex,
  FieldMeta,
  FieldType,
  ParamMeta,
  PickSource,
  ResponseMeta,
} from "../src/catalogue/types.ts";

type Json = Record<string, any>;

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "src/generated/catalogue");

/** Each API: the spec its Effect client was generated from, the client, and the namespace operations.ts imports it as. */
const APIS: Readonly<
  Record<
    ApiName,
    {
      readonly spec: string;
      readonly client: string;
      readonly ns: string;
      readonly service: string;
    }
  >
> = {
  core: {
    spec: "../openapi-client/specs/core.json",
    client: "@bunny.net/api-client-effect-core",
    ns: "Core",
    service: "BunnyCoreService",
  },
  compute: {
    spec: "../openapi-client/specs/compute.json",
    client: "@bunny.net/api-client-effect-compute",
    ns: "Compute",
    service: "BunnyComputeService",
  },
  "magic-containers": {
    spec: "catalogue/specs/magic-containers.json",
    client: "@bunny.net/api-client-effect-magic-containers",
    ns: "MagicContainers",
    service: "BunnyMagicContainersService",
  },
  database: {
    spec: "catalogue/specs/database.json",
    client: "@bunny.net/api-client-effect-database",
    ns: "Database",
    service: "BunnyDatabaseService",
  },
};

const OVERLAY_DIR = join(ROOT, "catalogue/overlay");
const overlays: Array<Overlay & { file: string }> = [];
for (const file of readdirSync(OVERLAY_DIR)
  .filter(
    (name) => name.endsWith(".ts") && !["types.ts", "shared.ts"].includes(name),
  )
  .sort()) {
  const loaded = (await import(join(OVERLAY_DIR, file))).default as
    | Overlay
    | ReadonlyArray<Overlay>;
  for (const overlay of Array.isArray(loaded) ? loaded : [loaded])
    overlays.push({ ...overlay, file });
}

const problems: string[] = [];
/** The API being processed; the schema helpers below read its components. */
let schemas: Json = {};
// Flags every command has, or a generated one adds: an API field may not take one.
const RESERVED = new Set([
  "profile",
  "output",
  "api-key",
  "verbose",
  "help",
  "version",
  "force",
  "dry-run",
]);

const refName = (schema: Json | undefined): string | undefined =>
  typeof schema?.$ref === "string" ? schema.$ref.split("/").at(-1) : undefined;

/** A schema with its `$ref`, and a single-entry `allOf`/`oneOf` around one, resolved. */
const deref = (schema: Json | undefined): Json => {
  if (!schema) return {};
  const name = refName(schema);
  if (name) return deref(schemas[name]);
  const wrapped = schema.allOf ?? schema.oneOf;
  if (Array.isArray(wrapped)) {
    const real = wrapped.filter((part: Json) => part.type !== "null");
    if (real.length === 1) return deref(real[0]);
  }
  return schema;
};

const kebab = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();

const lowerFirst = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1);
const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
const methodOf = (operationId: string) =>
  lowerFirst(operationId.replace(/_/g, ""));

/** `Get Billing Details` as `Get billing details.` */
const sentence = (summary: string) =>
  `${summary.charAt(0).toUpperCase()}${summary.slice(1).replace(/\b([A-Z])([a-z]+)\b/g, (word) => word.toLowerCase())}`.replace(
    /\.?$/,
    ".",
  );

const scalarType = (schema: Json): FieldType | undefined => {
  const type = Array.isArray(schema.type)
    ? schema.type.find((t: string) => t !== "null")
    : schema.type;
  if (type === "array") {
    return scalarType(deref(schema.items)) ? "array" : undefined;
  }
  return ["string", "integer", "number", "boolean"].includes(type)
    ? type
    : undefined;
};

const field = (
  name: string,
  raw: Json,
  required: boolean,
): FieldMeta | undefined => {
  const schema = deref(raw);
  const type = scalarType(schema);
  if (!type) return undefined;
  const items = type === "array" ? deref(schema.items) : schema;
  return {
    name,
    flag: kebab(name),
    type,
    required,
    ...(raw.description || schema.description
      ? {
          description: String(raw.description ?? schema.description)
            .split("\n")[0]
            ?.replace(/^\(Optional\)\s*/i, "")
            .replace(/^Determines (if |whether )?/i, (_, which?: string) =>
              which ? "Whether " : "",
            )
            .replace(/^./, (first) => first.toUpperCase()),
        }
      : {}),
    ...(schema.format ? { format: schema.format } : {}),
    ...(Array.isArray(items.enum) ? { enum: items.enum } : {}),
    ...(Array.isArray(items["x-enumNames"])
      ? { enumNames: items["x-enumNames"] }
      : {}),
  };
};

/** Integer enums of a model, at its top level and one array or object below. */
const enumsOf = (model: string): Record<string, EnumMeta> => {
  const found: Record<string, EnumMeta> = {};
  const walk = (schema: Json, prefix: string, depth: number) => {
    for (const [key, raw] of Object.entries<Json>(schema.properties ?? {})) {
      const property = deref(raw);
      const target =
        property.type === "array" ? deref(property.items) : property;
      if (
        Array.isArray(target.enum) &&
        Array.isArray(target["x-enumNames"]) &&
        target.type === "integer"
      ) {
        found[`${prefix}${key}`] = {
          values: target.enum,
          names: target["x-enumNames"],
        };
      } else if (depth < 1 && target.properties) {
        walk(target, `${prefix}${key}.`, depth + 1);
      }
    }
  };
  walk(deref(schemas[model]), "", 0);
  return found;
};

const responseOf = (operation: Json): ResponseMeta => {
  for (const status of ["200", "201"]) {
    const content = operation.responses?.[status]?.content;
    const schema = content?.["application/json"]?.schema;
    if (!schema) continue;
    const model = refName(schema);
    if (model?.startsWith("PaginationListModelOf")) {
      const item = refName(deref(schemas[model]).properties?.Items?.items);
      return item
        ? { shape: "page", model: item, enums: enumsOf(item) }
        : { shape: "page" };
    }
    if (model) return { shape: "item", model, enums: enumsOf(model) };
    if (schema.type === "array") {
      const item = refName(schema.items);
      return item
        ? { shape: "list", model: item, enums: enumsOf(item) }
        : { shape: "list" };
    }
    return { shape: "item" };
  }
  return { shape: "none" };
};

const modelFields = (model: string | undefined): Set<string> =>
  new Set(
    Object.keys(deref(model ? schemas[model] : undefined).properties ?? {}),
  );

interface Generated {
  readonly meta: CommandMeta;
  readonly api: ApiName;
  readonly method: string;
  readonly hasInput: boolean;
}

const generated: Generated[] = [];
const internals: Array<{
  id: string;
  api: ApiName;
  method: string;
  hasInput: boolean;
}> = [];
const sources: Array<
  PickSource & { method: string; hasInput: boolean; api: ApiName }
> = [];

for (const [api, config] of Object.entries(APIS) as Array<
  [ApiName, (typeof APIS)[ApiName]]
>) {
  const mine = overlays.filter((overlay) => overlay.api === api);
  if (mine.length === 0) continue;
  const spec: Json = JSON.parse(readFileSync(join(ROOT, config.spec), "utf8"));
  schemas = spec.components?.schemas ?? {};
  const merge = <
    K extends "groups" | "commands" | "calls" | "views" | "dx" | "pickSources",
  >(
    key: K,
  ) => {
    const merged: Record<string, unknown> = {};
    for (const overlay of mine) {
      for (const [name, value] of Object.entries(overlay[key] ?? {})) {
        if (name in merged && key !== "groups" && key !== "views")
          problems.push(
            `${overlay.file}: ${key}.${name} is also set in another overlay file`,
          );
        merged[name] = value;
      }
    }
    return merged as NonNullable<Overlay[K]>;
  };
  const groups = merge("groups");
  const named = merge("commands");
  const calls = merge("calls");
  const views = merge("views");
  const dxByPath = merge("dx") as Readonly<Record<string, Dx>>;
  const pickSources = merge("pickSources");
  const hidden = new Set(mine.flatMap((overlay) => overlay.hidden ?? []));
  const operationIds = new Set<string>();

  for (const [httpPath, item] of Object.entries<Json>(spec.paths)) {
    for (const [verb, operation] of Object.entries<Json>(item)) {
      if (!["get", "post", "put", "delete", "patch"].includes(verb)) continue;
      const operationId: string = operation.operationId;
      operationIds.add(operationId);
      const tag: string = operation.tags?.[0] ?? "";
      const response = responseOf(operation);

      for (const [id, source] of Object.entries(pickSources)) {
        if (source === operationId) {
          sources.push({
            id,
            api,
            response,
            method: methodOf(operationId),
            hasInput: (operation.parameters ?? []).length > 0,
          });
        }
      }
      if (calls[operationId]) {
        internals.push({
          id: calls[operationId],
          api,
          method: methodOf(operationId),
          hasInput:
            (operation.parameters ?? []).length > 0 ||
            Boolean(operation.requestBody),
        });
      }
      if (hidden.has(operationId)) continue;
      const name =
        named[operationId] ??
        (groups[tag]
          ? `${groups[tag].name} ${kebab(operation.summary ?? operationId)}`
          : undefined);
      if (!name) continue;

      const path = name.split(" ");
      const params: ParamMeta[] = [];
      for (const raw of operation.parameters ?? []) {
        const meta = field(
          raw.name,
          { ...raw.schema, description: raw.description },
          Boolean(raw.required),
        );
        if (!meta) {
          problems.push(`${name}: parameter ${raw.name} is not a scalar`);
          continue;
        }
        params.push({ ...meta, in: raw.in === "path" ? "path" : "query" });
      }

      let body: BodyMeta | undefined;
      const bodySchema =
        operation.requestBody?.content?.["application/json"]?.schema;
      if (bodySchema) {
        const resolved = deref(bodySchema);
        const required = new Set<string>(resolved.required ?? []);
        body = {
          required: Boolean(operation.requestBody.required),
          fields: Object.entries<Json>(resolved.properties ?? {}).flatMap(
            ([key, raw]) => {
              const meta = field(key, raw, required.has(key));
              return meta ? [meta] : [];
            },
          ),
        };
      }

      const known = modelFields(response.model);
      const view = response.model ? views[response.model] : undefined;
      for (const column of view ?? []) {
        if (!known.has(column.split(".")[0] ?? "")) {
          problems.push(
            `views.${response.model}: ${column} is not a field of the model`,
          );
        }
      }
      const dx = dxByPath[name] ?? {};
      for (const column of dx.columns ?? []) {
        if (!known.has(column.split(".")[0] ?? ""))
          problems.push(`dx["${name}"].columns: ${column} is not a field`);
      }
      for (const input of [
        ...params.filter((p) => p.in !== "path"),
        ...(body?.fields ?? []),
      ]) {
        if (RESERVED.has(input.flag))
          problems.push(
            `${name}: --${input.flag} is a flag the CLI owns; rename it in the generator`,
          );
      }
      const inputs = new Set([
        ...params.map((p) => p.name),
        ...(body?.fields ?? []).map((f) => f.name),
      ]);
      for (const asked of [...(dx.ask ?? []), ...(dx.positional ?? [])]) {
        if (!inputs.has(asked))
          problems.push(`dx["${name}"].ask: ${asked} is not an input`);
      }
      for (const [param, pick] of Object.entries(dx.pick ?? {})) {
        if (!params.some((p) => p.name === param && p.in === "path")) {
          problems.push(`dx["${name}"].pick: ${param} is not a path parameter`);
        }
        if (!(pick.from in pickSources))
          problems.push(`dx["${name}"].pick: no pick source ${pick.from}`);
      }

      generated.push({
        api,
        method: methodOf(operationId),
        hasInput: params.length > 0 || body !== undefined,
        meta: {
          id: path.join("."),
          path,
          operationId,
          api,
          http: { method: verb.toUpperCase(), path: httpPath },
          summary: dx.describe ?? sentence(operation.summary ?? name),
          ...(operation.description
            ? { description: String(operation.description).trim() }
            : {}),
          readOnly: verb === "get",
          destructive: verb === "delete",
          params,
          ...(body ? { body } : {}),
          response,
          ...(view
            ? {
                view: view.filter(
                  (f) => !secretFields.includes(f.split(".")[0] ?? ""),
                ),
              }
            : {}),
          secretFields: [...secretFields],
          dx,
        },
      });
    }
  }

  for (const operationId of [
    ...Object.keys(named),
    ...Object.keys(calls),
    ...hidden,
    ...Object.values(pickSources),
  ]) {
    if (!operationIds.has(operationId))
      problems.push(
        `overlay names ${operationId}, which the spec does not have`,
      );
  }
  for (const path of Object.keys(dxByPath)) {
    if (!generated.some((g) => g.meta.path.join(" ") === path))
      problems.push(`dx names "${path}", which is no command`);
  }
}
const commandIds = new Map<string, string>();
for (const { meta } of generated) {
  const seen = commandIds.get(meta.id);
  if (seen)
    problems.push(
      `${meta.operationId} and ${seen} are both "${meta.path.join(" ")}"`,
    );
  commandIds.set(meta.id, meta.operationId);
}
if (problems.length > 0) {
  console.error(problems.map((problem) => `  ${problem}`).join("\n"));
  throw new Error(
    `The overlay does not fit the spec (${problems.length} problems).`,
  );
}

const families = new Map<string, FamilyIndex & { commands: CommandMeta[] }>();
const generatedFamilies = new Map(
  overlays
    .flatMap((overlay) => Object.values(overlay.groups ?? {}))
    .map((g) => [g.name, g.description]),
);
for (const { meta } of generated.sort((a, b) =>
  a.meta.id.localeCompare(b.meta.id),
)) {
  const [name = ""] = meta.path;
  const family = families.get(name) ?? {
    name,
    description: generatedFamilies.get(name) ?? "",
    generated: generatedFamilies.has(name),
    leaves: [],
    commands: [],
  };
  family.leaves.push({
    leaf: meta.path.slice(1).join(" "),
    summary: meta.summary,
    aliases: [...(meta.dx.aliases ?? [])],
  });
  family.commands.push(meta);
  families.set(name, family);
}

const files = new Map<string, string>();
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const banner =
  "// @generated by packages/cli/scripts/generate-catalogue.ts. Do not edit.\n";

for (const family of families.values()) {
  files.set(`${family.name}.json`, json({ commands: family.commands }));
}
files.set(
  "sources.json",
  json(sources.map(({ id, response }) => ({ id, response }))),
);
const index = [...families.values()].map(({ commands: _, ...entry }) => entry);
files.set(
  "index.ts",
  `${banner}import type { FamilyCatalogue, FamilyIndex } from "@/catalogue/types.ts";

export const FAMILIES: ReadonlyArray<FamilyIndex> = ${JSON.stringify(index, null, 2)};

/** Each family's slice, loaded only when one of its commands runs. */
export const SLICES: Readonly<Record<string, () => Promise<FamilyCatalogue>>> = {
${[...families.keys()].map((name) => `  ${JSON.stringify(name)}: () => import("./${name}.json").then((m) => m.default as unknown as FamilyCatalogue),`).join("\n")}
};
`,
);
const call = ({
  api,
  method,
  hasInput,
}: {
  api: ApiName;
  method: string;
  hasInput: boolean;
}) => {
  const { ns, service } = APIS[api];
  return hasInput
    ? `{ api: "${api}", run: (client: ${ns}.${service}, input) => client.${method}(input as ${ns}.${upperFirst(method)}Input) }`
    : `{ api: "${api}", run: (client: ${ns}.${service}) => client.${method}() }`;
};
const used = new Set<ApiName>(
  [...generated, ...sources, ...internals].map((entry) => entry.api),
);
const ids = new Set<string>();
for (const entry of internals) {
  if (generated.some((g) => g.meta.id === entry.id) || ids.has(entry.id))
    problems.push(`calls: ${entry.id} is used twice`);
  ids.add(entry.id);
}
files.set(
  "operations.ts",
  `${banner}${[...used].map((api) => `import type * as ${APIS[api].ns} from "${APIS[api].client}";`).join("\n")}
import type { Operations } from "@/catalogue/operation.ts";

export const operations: Operations = {
${generated.map((g) => `  ${JSON.stringify(g.meta.id)}: ${call({ api: g.api, method: g.method, hasInput: g.hasInput })},`).join("\n")}
${sources.map((source) => `  ${JSON.stringify(source.id)}: ${call(source)},`).join("\n")}
${internals.map((entry) => `  ${JSON.stringify(entry.id)}: ${call(entry)},`).join("\n")}
};
`,
);
if (problems.length > 0) {
  console.error(problems.map((problem) => `  ${problem}`).join("\n"));
  throw new Error(
    `The overlay does not fit the spec (${problems.length} problems).`,
  );
}

// Written as biome formats it, so the check and the repository's lint agree on every byte.
for (const [file, text] of files) {
  const run = Bun.spawnSync(
    ["bunx", "biome", "format", `--stdin-file-path=${join(OUT, file)}`],
    {
      stdin: new TextEncoder().encode(text),
      cwd: ROOT,
    },
  );
  if (run.exitCode !== 0)
    throw new Error(`biome could not format ${file}: ${run.stderr.toString()}`);
  files.set(file, run.stdout.toString());
}

if (process.argv.includes("--check")) {
  const stale = [...files].filter(([file, text]) => {
    try {
      return readFileSync(join(OUT, file), "utf8") !== text;
    } catch {
      return true;
    }
  });
  if (stale.length > 0) {
    throw new Error(
      `Stale: ${stale.map(([file]) => file).join(", ")}. Run the generator.`,
    );
  }
} else {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const [file, text] of files) writeFileSync(join(OUT, file), text);
  console.log(
    `${generated.length} commands in ${families.size} families, ${sources.length} pick sources.`,
  );
}

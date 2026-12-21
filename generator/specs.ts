/**
 * The specs the CLI is generated from: where each is pinned and published,
 * which generated client runs it, and how they're read and merged into the
 * one document the rest of the generator reads.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { ApiMeta } from "@bunny.net/ir";
import {
  apiKeyWay,
  checkOperationIds,
  checkPathTaken,
  checkSchemaClash,
  checkUndeclaredNulls,
  fail,
  HTTP_METHODS,
  type Operation,
  type Schema,
  type Spec,
} from "./checks/spec.ts";

interface SpecSource {
  /** The API's name: `specs/<client>.json`, and each command's `client`. */
  readonly client: string;
  /**
   * Where the team publishes it; `--fetch` refreshes the pin from here. A spec
   * cut by hand from an unpublished one has none, and says why in `handCut`.
   */
  readonly url?: string;
  /**
   * Why this spec is a hand-cut fragment rather than a published spec, and
   * what replaces it: a spec gap reported to the owning team. `--fetch` skips it.
   */
  readonly handCut?: string;
  /**
   * The generated Effect client that runs its operations, and its service.
   * Without one, the catalogue's generic executor runs them, decoding each
   * answer with the JSON Schema the IR carries for it.
   */
  readonly generated?: {
    readonly pkg: string;
    readonly service: string;
    /**
     * The package doesn't export its per-operation response Schemas
     * (`<Operation>ResponseStatus200`), so answers are typed by the service
     * method's return type and `read` doesn't check them again.
     */
    readonly noResponseSchemas?: true;
    /**
     * The package doesn't export each operation's input type (`<Operation>Input`) from its barrel,
     * so a call's input is typed as the service method's parameter instead.
     */
    readonly noInputTypes?: true;
  };
}

/**
 * Every spec the CLI is generated from, and the Effect client that runs it.
 * Adding a spec here adds its commands and MCP tools.
 */
export const SPECS: ReadonlyArray<SpecSource> = [
  {
    client: "core",
    url: "https://core-api-public-docs.b-cdn.net/docs/v3/public.json",
    generated: { pkg: "@bunny.net/api-client-effect-v4-core", service: "BunnyCore" },
  },
  {
    client: "compute",
    url: "https://core-api-public-docs.b-cdn.net/docs/v3/compute.json",
    generated: { pkg: "@bunny.net/api-client-effect-v4-compute", service: "BunnyCompute" },
  },
  {
    client: "database",
    url: "https://api.bunny.net/database/docs/private/api.json",
    // Its barrel exports the component Schemas, not each operation's response Schemas.
    generated: { pkg: "@bunny.net/api-client-effect-v4-database", service: "BunnyDatabase", noResponseSchemas: true },
  },
  {
    // Magic Containers (api.bunny.net/mc), pinned 2026-12-16 at info.version 1.0 (the spec doesn't bump it).
    // The current CLI reads the same document; the docs site has no copy of its own.
    client: "containers",
    url: "https://api-mc.opsbunny.net/docs/public/swagger.json",
    // Its barrel exports the component Schemas, not each operation's input type or response Schemas.
    generated: {
      pkg: "@bunny.net/api-client-effect-v4-magic-containers",
      service: "BunnyMagicContainers",
      noResponseSchemas: true,
      noInputTypes: true,
    },
  },
  {
    // Stream (video.bunnycdn.com), pinned 2026-12-16 at info.version 1.6.34. The docs site's copy
    // (bunny.net/docs/api-reference/stream/openapi.json) is older (1.0.0); this is the one the API serves.
    // No @bunny.net/api-client-effect-v4-stream is published, so the generic executor runs it.
    client: "stream",
    url: "https://video.bunnycdn.com/openapi/bunnynet-video-api.public.json",
  },
  {
    // Stream Live (video.bunnycdn.com/library/{libraryId}/live/...), info.version 1.6.31.
    client: "stream-live",
    handCut:
      "Stream Live isn't in Stream's public spec yet. This is the released CLI's specs/stream-live.json, cut by hand " +
      "from the preview Stream spec (which needs auth). Once the public spec has /library/{libraryId}/live, " +
      "delete this file and entry and move the live overlay entries to Stream's spec. Reported to the Stream team.",
  },
];

/** The specs a generated client runs: what `operations.ts` imports. */
export const CLIENT_SPECS = SPECS.flatMap(({ client, generated }) => (generated ? [{ client, ...generated }] : []));
export const hasClient = (client: string) => CLIENT_SPECS.some((spec) => spec.client === client);

const specPath = (client: string) => new URL(`../specs/${client}.json`, import.meta.url);

/** A pinned spec, parsed. */
export interface Loaded {
  readonly client: string;
  readonly spec: Spec;
}

/** Every pinned spec in `specs/`, parsed. */
export const readSpecs = (): Promise<Array<Loaded>> =>
  Promise.all(
    SPECS.map(async ({ client }) => ({ client, spec: JSON.parse(await readFile(specPath(client), "utf8")) as Spec })),
  );

/** Refresh every published pin from where its team publishes it. */
export async function fetchSpecs(): Promise<void> {
  for (const { client, url } of SPECS) {
    if (!url) continue;
    const response = await fetch(url);
    await writeFile(specPath(client), JSON.stringify(await response.json(), null, 2));
  }
}

/**
 * How an API is reached. One with a generated client needs only its URL;
 * one without also says how the key is sent (from its security scheme),
 * since the generic executor sends it.
 */
function apiMeta(client: string, baseUrl: string, part: Spec): ApiMeta {
  const generated = SPECS.find((source) => source.client === client)?.generated;
  if (generated) return { baseUrl, clientPackage: generated.pkg };
  const way = apiKeyWay(client, part);
  if ("problem" in way) throw new Error(way.problem);

  return { baseUrl, auth: { in: way.in, name: way.name } };
}

/** The specs as one document, and what merging them found. */
export interface Merged {
  /**
   * The specs merged into one, so every helper reads a single document.
   * Paths gain their server's prefix (`/database/v3/...`) and each operation
   * remembers which client runs it.
   */
  readonly spec: Spec;
  /** `hidden` entries naming an operation without an operationId by method and path, found in a spec. */
  readonly unnamedHidden: ReadonlySet<string>;
  /** How each API is reached, by client. */
  readonly apis: Record<string, ApiMeta>;
}

/**
 * Merge the pinned specs, failing on the first problem. Mutates `loaded`: hidden operations
 * without an operationId are dropped, and the overlay's `undeclaredNulls` made nullable.
 */
export function mergeSpecs(
  loaded: ReadonlyArray<Loaded>,
  overlay: { readonly hidden: ReadonlySet<string>; readonly undeclaredNulls: ReadonlyArray<string> },
): Merged {
  const spec: Spec = { info: { version: "" }, paths: {}, components: { schemas: {} } };
  const unnamedHidden = new Set<string>();
  const apis: Record<string, ApiMeta> = {};
  for (const { client, spec: part } of loaded) {
    const server = (part.servers?.[0]?.url ?? "https://api.bunny.net").replace(/\/$/, "");
    const prefix = new URL(server).pathname.replace(/\/$/, "");
    apis[client] = apiMeta(client, server, part);
    fail(checkOperationIds(client, part.paths, overlay.hidden));
    for (const [path, item] of Object.entries(part.paths)) {
      // The overlay hides an operation without an operationId by method and path (`"POST /apps/{appId}/exec"`).
      for (const method of HTTP_METHODS) {
        const operation = item[method];
        if (!operation || operation.operationId) continue;
        const key = `${method.toUpperCase()} ${path}`;
        unnamedHidden.add(key);
        delete item[method];
      }
      // An operation (or its path) may name its own server: remember it, so requests are described
      // with the host the client really calls.
      const pathServer = (item as { servers?: Array<{ url: string }> }).servers?.[0]?.url;
      const tagged = Object.fromEntries(
        Object.entries(item).map(([method, operation]) => {
          if (typeof operation !== "object" || !operation || Array.isArray(operation)) return [method, operation];
          const own = ((operation as Operation).servers?.[0]?.url ?? pathServer)?.replace(/\/$/, "");
          return [method, { ...operation, "x-client": client, ...(own && own !== server ? { "x-server": own } : {}) }];
        }),
      );
      fail(checkPathTaken(client, prefix + path, spec.paths));
      spec.paths[prefix + path] = tagged;
    }
    for (const [name, schema] of Object.entries(part.components?.schemas ?? {})) {
      // Shared names (ApiErrorData) keep the first definition.
      fail(checkSchemaClash(client, name, schema, spec.components.schemas[name], hasClient(client)));
      spec.components.schemas[name] ??= schema;
    }
  }
  // Spec bugs the overlay works around: a field the API sends as null, declared as never null.
  fail(checkUndeclaredNulls(spec.components.schemas, overlay.undeclaredNulls));
  for (const entry of overlay.undeclaredNulls) {
    const [model, field] = entry.split(".") as [string, string];
    const properties = (spec.components.schemas[model] as Schema).properties as Record<string, Schema>;
    // "Nothing yet" comes as null or, for text, as "": neither is refused.
    (properties[field] as Schema).nullable = true;
    delete (properties[field] as Schema).minLength;
  }

  return { spec, unnamedHidden, apis };
}

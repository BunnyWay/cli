/**
 * The MCP tools, transport-free: what the agent sees (tool list) and what
 * happens when it calls one. `bunny mcp` (`@bunny.net/cli`) serves this over
 * stdio or a long-lived HTTP server; `apps/mcp-edge` serves it from a bunny.net Edge Script.
 *
 * Generated commands and business-object actions come from one list,
 * `@bunny.net/domain`'s `discovery`, so a tool, `bunny_search`,
 * `bunny_describe` and `bunny_run` agree on what exists: an action that
 * replaces a generated command stands in for it everywhere, and an action
 * that needs this machine (its IR `needs`: local files, programs, git, a
 * browser) is never offered. The one thing a host may add is `vault` (see
 * `Options.local`): the stdio server runs on the person's machine, and an
 * action that only names a saved connection takes no secret.
 *
 * No Node built-ins here, so it bundles for any Web-standard runtime.
 */

import {
  type Account,
  Api,
  accountLive,
  apiLive,
  apiPlanning,
  buildInput,
  Catalogue,
  CommandInputError,
  type CommandMeta,
  clientLayer,
  describeFilesPlan,
  describePlan,
  type Files,
  filesLive,
  filesPlanning,
  hasNames,
  idOf,
  inputSchema,
  isName,
  makeFilesPlan,
  makePlan,
  plansFiles,
  present,
  type Registry,
  registryLive,
  resolveName,
  resolveNames,
  SHAPE_KEYS,
  type ShapeOptions,
  shape,
} from "@bunny.net/catalogue";
import {
  type ActionEntry,
  actionInputSchema,
  type Capability,
  type DomainFailure,
  DRY_RUN,
  describeEntry,
  discovery,
  type Entry,
  type LocalPorts,
  localUnavailable,
  makeLocalPlan,
  offeredWith,
  Planning,
  probeHttp,
  type Vault,
  vaultPlanning,
  webHttp,
  webPlanning,
} from "@bunny.net/domain";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import pkg from "../package.json" with { type: "json" };

export const SERVER = {
  name: "bunny",
  version: pkg.version,
  instructions: [
    "Tools for the bunny.net API. Pull zones are the CDN, dns manages DNS zones and records, storage is Edge Storage, stream is video.",
    "If no tool fits, use bunny_search, then bunny_describe, then bunny_run.",
    "Results show a few default fields per resource; pass `fields` for others or `full: true` for everything.",
    "An id whose schema says so takes a name instead (a DNS zone's domain, a pull zone's name): it's looked up, so there's no need to list first.",
    "Tools marked destructive delete or invalidate something (a resource, a key, a password, a cache): confirm with the user first.",
    "Tools that change something take `dryRun: true` where they list it, to see the requests without sending them.",
  ].join(" "),
} as const;

export const MODES = ["agent", "search", "all"] as const;
export type Mode = (typeof MODES)[number];

/** Default cap on list results for agents. */
const DEFAULT_LIMIT = 25;

/**
 * The ports every call reaches: `Api`, `Files`, `Registry` and `Account`, and the local ones. No
 * tool needs a local port MCP doesn't offer (see `discovery`'s `local`), so
 * those are stand-ins that die if reached; `Probe` and `Web` are real.
 */
export type Ports = Layer.Layer<Api | Files | Registry | Account | LocalPorts>;

/**
 * The local ports for a live call: a probe and web requests over the call's
 * HTTP client (only what the request says, no key), and Process, Git,
 * Browser and Workspace unavailable.
 */
export const mcpLocalPorts = Layer.mergeAll(localUnavailable("the MCP server"), probeHttp, webHttp);

export interface Options {
  /** agent: hand-picked tools + search. search: only the search trio. all: one tool per command. */
  readonly mode: Mode;
  readonly transport: "stdio" | "http";
  readonly groups: ReadonlyArray<string>;
  readonly readOnly: boolean;
  /** Whether results may hold secret fields asked for by name or with `full`. Set when the server starts; a connection can't turn it on. */
  readonly secretFields?: boolean;
  /**
   * The key for stdio, resolved by the host (the CLI reads `--api-key`, the
   * environment and profiles). Without it, stdio falls back to BUNNYNET_API_KEY.
   * HTTP ignores it: every request brings its own key.
   */
  readonly credential?: { readonly apiKey: Redacted.Redacted<string>; readonly baseUrl?: string };
  /**
   * The ports to call through instead of the live clients for the caller's
   * key. Tests pass `apiInMemory`, `filesInMemory`, `localUnavailable` and
   * `probeInMemory`.
   */
  readonly ports?: Ports;
  /** Milliseconds each API request may take to answer (0: no limit). Left out, the catalogue's default. */
  readonly timeout?: number;
  /**
   * What the host's machine offers beyond any server's (`REMOTE_CAPABILITIES`), with the port for it. Only
   * `bunny mcp` over stdio passes one: it runs on the person's own machine, so its tools may read the connections
   * they saved there (`vault`), by name. A remote server (HTTP, the Edge Script) passes none, and offers no action
   * that needs it. An action taking a secret is never a tool, whatever the host offers.
   */
  readonly local?: { readonly vault: Layer.Layer<Vault> };
}

/** The capabilities a connection's host adds to every server's. */
const offeredBy = (options: Pick<Options, "local">): ReadonlySet<Capability> =>
  new Set<Capability>(options.local?.vault ? ["vault"] : []);

export const splitList = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Server flags are the ceiling. A connection's query parameters can only
 * narrow them: fewer groups, read-only on, a smaller mode.
 */
export const narrow = (base: Options, params: URLSearchParams): Options => {
  const asked = splitList(params.get("groups") ?? "");
  const groups =
    asked.length === 0 ? base.groups : asked.filter((g) => base.groups.length === 0 || base.groups.includes(g));
  // Every group asked for was outside the ceiling: nothing, rather than everything.
  const none = asked.length > 0 && groups.length === 0;
  const readOnly = base.readOnly || params.get("readOnly") === "1" || params.get("readOnly") === "true";
  const mode = MODES.find((m) => m === params.get("mode"));

  // `all` is only reachable when the server itself runs in `all`.
  return {
    ...base,
    groups: none ? [NO_GROUP] : groups,
    readOnly,
    mode: mode && (mode !== "all" || base.mode === "all") ? mode : base.mode,
  };
};

/** A group no command has: what a connection gets when it asks only for groups the server doesn't serve. */
const NO_GROUP = "\u0000none";

const connectionOptions = (base: Options) =>
  Effect.map(
    Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    (request): Options =>
      Option.isNone(request) ? base : narrow(base, new URL(request.value.url, "http://localhost").searchParams),
  );

const text = (value: unknown, isError = false) =>
  new McpSchema.CallToolResult({
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
    ...(isError && { isError: true }),
  });

/**
 * The caller's key. Over HTTP every request brings its own (`AccessKey` or
 * `Authorization: Bearer`), so a deployed server holds no secret and serves
 * many accounts. Over stdio the key comes from the environment.
 */
const resolveKey = (options: Options) =>
  Effect.gen(function* () {
    const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
    if (Option.isSome(request)) {
      const headers = request.value.headers;
      const key = headers.accesskey ?? headers.authorization?.replace(/^Bearer\s+/i, "");
      if (key) return Redacted.make(key);
    }
    if (options.transport === "http") {
      return yield* new CommandInputError({
        message: "Send your bunny.net API key in the AccessKey header (or Authorization: Bearer <key>).",
      });
    }

    if (options.credential) return options.credential.apiKey;

    return yield* Config.Redacted("BUNNYNET_API_KEY").pipe(
      Effect.mapError(() => new CommandInputError({ message: "Set BUNNYNET_API_KEY for the MCP server." })),
    );
  });

/** The ports for this call: the host's, or the live clients for the caller's key; and what the host adds (`local`). */
const portsFor = (options: Options): Effect.Effect<Ports, CommandInputError> =>
  Effect.map(basePorts(options), (ports) => (options.local ? Layer.merge(ports, options.local.vault) : ports));

const basePorts = (options: Options): Effect.Effect<Ports, CommandInputError> =>
  options.ports
    ? Effect.succeed(options.ports)
    : Effect.map(resolveKey(options), (key) => {
        const baseUrl = options.transport === "stdio" ? options.credential?.baseUrl : undefined;

        return Layer.mergeAll(apiLive, filesLive, registryLive, accountLive, mcpLocalPorts).pipe(
          Layer.provide(
            clientLayer(key, {
              ...(baseUrl ? { baseUrl } : {}),
              ...(options.timeout !== undefined ? { resilience: { timeout: options.timeout } } : {}),
            }),
          ),
        );
      });

/** Within the connection's groups and read-only setting, and something this server can run. */
const inScope = (options: Options, entry: Entry) =>
  (options.groups.length === 0 || options.groups.includes(entry.group)) &&
  (!options.readOnly || entry.readOnly) &&
  offeredWith(entry, offeredBy(options));

// Generated commands ------------------------------------------------------

const toTool = (meta: CommandMeta, description?: string) =>
  new McpSchema.Tool({
    name: meta.tool,
    title: meta.summary,
    description: description ?? [meta.summary, meta.description].filter(Boolean).join("\n\n"),
    inputSchema: inputSchema(meta, { slim: true, shaping: true }) as McpSchema.ToolJson,
    annotations: { readOnlyHint: meta.readOnly, destructiveHint: meta.destructive, openWorldHint: true },
  });

/** Pull the shaping options out of a tool's arguments, unless the command has a parameter of the same name. */
const splitShaping = (meta: CommandMeta, payload: Readonly<Record<string, unknown>>) => {
  const own = new Set(meta.params.map((param) => param.name));
  const input: Record<string, unknown> = {};
  const shaping: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    ((SHAPE_KEYS as ReadonlyArray<string>).includes(key) && !own.has(key) ? shaping : input)[key] = value;
  }

  return { input, shaping };
};

const toShapeOptions = (options: Options, shaping: Record<string, unknown>): ShapeOptions => ({
  fields: Array.isArray(shaping.fields) ? shaping.fields.map(String) : undefined,
  full: shaping.full === true,
  limit: typeof shaping.limit === "number" ? shaping.limit : DEFAULT_LIMIT,
  redact: options.secretFields ? "unasked" : "always",
});

const runCommand = (options: Options, meta: CommandMeta, payload: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const { input, shaping } = splitShaping(meta, payload);
    const { body, ...params } = input;
    const given = { params, body };
    // An id given by name (a DNS zone's domain) is looked up first: a read, so it needs the key.
    const named = hasNames(meta, given);
    // Bad input fails here, before a key is needed.
    if (!named) yield* buildInput(meta, given);
    const ports = yield* portsFor(options);
    const result = yield* Effect.gen(function* () {
      const api = yield* Api;
      const invocation = named ? yield* resolveNames(meta, given) : given;
      return yield* api.run(meta.id, invocation);
    }).pipe(Effect.provide(ports));

    return text(shape(meta, result, toShapeOptions(options, shaping)) ?? { ok: true });
  }).pipe(
    // The same error document the CLI prints, plus the API's raw body: agents can use the detail.
    Effect.catch((error) =>
      Effect.succeed(
        text({ ...present(error).document, ...(error._tag === "ApiRejected" ? { details: error.body } : {}) }, true),
      ),
    ),
  );

// Business-object actions -------------------------------------------------

/**
 * One tool per action: `bunny_scripts_status`, `bunny_storage_zones_create`,
 * `bunny_stream_libraries_security_tokens_enable`. The same stages as the
 * CLI (decode the id and input through the object's Schemas, run the use
 * case over the `Api` port, encode through the action's output Schema),
 * with the document returned to the agent.
 */
const actionTool = (entry: ActionEntry) =>
  new McpSchema.Tool({
    name: entry.tool,
    title: entry.action.summary,
    description: `${entry.action.summary}. ${entry.object.description}.`,
    inputSchema: actionInputSchema(entry.object, entry.action) as McpSchema.ToolJson,
    annotations: { readOnlyHint: entry.readOnly, destructiveHint: entry.destructive, openWorldHint: true },
  });

/** A tool for every action some MCP server may run: those taking no secret. `inScope` says which this one does. */
const actionTools = new Map(
  discovery.actions.filter((entry) => !entry.takesSecret).map((entry) => [entry.tool, actionTool(entry)]),
);

/** Hide a dotted path in a document: `connection.password`. */
const withhold = (document: unknown, path: ReadonlyArray<string>): unknown => {
  const [head, ...rest] = path;
  if (head === undefined || document === null || typeof document !== "object" || !(head in document)) return document;
  const record = document as Record<string, unknown>;

  return { ...record, [head]: rest.length === 0 ? "<withheld>" : withhold(record[head], rest) };
};

const runAction = (options: Options, { object, action }: ActionEntry, payload: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const { id: given, [DRY_RUN]: dryRun, ...rest } = payload;
    const planning = dryRun === true && !action.readOnly;
    // An id given by name is looked up first, through the live ports: a read, so a dry run does it too.
    const rawId =
      action.target === "one" && isName(object.id.brand, given)
        ? yield* resolveName(object.id.brand, given).pipe(Effect.provide(yield* portsFor(options)))
        : idOf(object.id.brand, given);
    const id =
      action.target === "one"
        ? yield* Schema.decodeUnknownEffect(object.id.schema as Schema.Decoder<unknown>)(rawId).pipe(
            Effect.mapError(
              () =>
                new CommandInputError({
                  message: `${String(rawId)} isn't a valid ${object.singular} id${object.id.type === "integer" ? ": a positive whole number" : ""}`,
                }),
            ),
          )
        : undefined;
    const input = yield* Schema.decodeUnknownEffect(action.input as Schema.Decoder<unknown>)(rest).pipe(
      Effect.mapError((error) => new CommandInputError({ message: error.message.split("\n")[0] ?? "" })),
    );
    const ports = yield* portsFor(options);
    if (planning) {
      // Reads reach the API; writes are recorded, never sent.
      const plan = makePlan();
      const filesPlan = makeFilesPlan();
      const localPlan = makeLocalPlan();
      yield* action
        .run(id, input)
        .pipe(
          Effect.provide(
            Layer.mergeAll(
              apiPlanning(plan),
              filesPlanning(filesPlan),
              webPlanning(localPlan),
              ...(options.local ? [vaultPlanning(localPlan)] : []),
            ).pipe(Layer.provideMerge(ports)),
          ),
          Effect.provideService(Planning, localPlan),
        );

      return text({
        dryRun: true,
        writes: describePlan(plan),
        ...(plansFiles(filesPlan) ? { files: describeFilesPlan(filesPlan) } : {}),
        ...(localPlan.steps.length > 0 ? { local: localPlan.steps } : {}),
      });
    }
    const value = yield* action.run(id, input).pipe(Effect.provide(ports));
    const document = yield* Schema.encodeUnknownEffect(action.output as Schema.Codec<unknown, unknown, never, never>)(
      value,
    ).pipe(Effect.orDie);

    return text(
      (action.secrets ?? []).reduce<unknown>((current, path: string) => withhold(current, path.split(".")), document),
    );
  }).pipe(
    Effect.catch((error: DomainFailure | CommandInputError) => Effect.succeed(text(present(error).document, true))),
  );

/** Run whatever an entry is. */
const runEntry = (options: Options, entry: Entry, payload: Readonly<Record<string, unknown>>) =>
  entry.kind === "action" ? runAction(options, entry, payload) : runCommand(options, entry.meta, payload);

// Search, describe, run ---------------------------------------------------

const searchTools = [
  new McpSchema.Tool({
    name: "bunny_search",
    description:
      "Find bunny.net commands and actions for a task when no other tool fits. Returns tool names for bunny_describe and bunny_run.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "What you want to do, e.g. 'add hostname to pull zone'" } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  }),
  new McpSchema.Tool({
    name: "bunny_describe",
    description:
      "Get the input schema of a bunny.net command or action, and what it returns, before running it. Says whether it's destructive.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Tool name from bunny_search" },
        full: { type: "boolean", description: "Include every optional body field. Large for pull zones." },
      },
      required: ["tool"],
    },
    annotations: { readOnlyHint: true },
  }),
  new McpSchema.Tool({
    name: "bunny_run",
    description:
      "Run a bunny.net command or action found with bunny_search. `input` must match the schema from bunny_describe. Ones marked destructive delete or invalidate something: confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string" },
        input: { type: "object" },
        fields: { type: "array", items: { type: "string" }, description: "Response fields instead of the default" },
        full: { type: "boolean", description: "Return the whole response, unshaped" },
        limit: { type: "integer", description: `Maximum list items (default ${DEFAULT_LIMIT})` },
      },
      required: ["tool"],
    },
    annotations: { destructiveHint: true, openWorldHint: true },
  }),
];

const callSearchTool = (options: Options, name: string, payload: Readonly<Record<string, unknown>>) => {
  if (name === "bunny_search") {
    return Effect.succeed(
      text(discovery.search(String(payload.query ?? ""), { include: (entry) => inScope(options, entry) })),
    );
  }
  const entry = typeof payload.tool === "string" ? discovery.find(payload.tool) : undefined;
  if (!entry || !inScope(options, entry)) {
    return Effect.succeed(text(`Unknown tool ${String(payload.tool)}. Use bunny_search first.`, true));
  }
  if (name === "bunny_describe") {
    return Effect.succeed(text(describeEntry(entry, { full: payload.full === true, offered: offeredBy(options) })));
  }
  const { tool: _, input, ...shaping } = payload;

  return runEntry(options, entry, { ...((input ?? {}) as Record<string, unknown>), ...shaping });
};

// The tool list -----------------------------------------------------------

const agentPicks = new Map(
  Catalogue.agentTools.flatMap(({ id, description }) => {
    const entry = discovery.commands.find((command) => command.meta.id === id);

    return entry ? [[entry.tool, { entry, description }] as const] : [];
  }),
);

/**
 * What agent mode loads before any search: every business-object action but a settings group's
 * (dozens of `enable` / `disable` / `set` tools; `bunny_search` finds them), and the overlay's picks.
 */
const upFront = (entry: Entry) => (entry.kind === "action" ? !entry.settings : agentPicks.has(entry.tool));

/** What a connection lists: by mode, then narrowed by its groups and read-only setting. */
export const listTools = (options: Options): ReadonlyArray<McpSchema.Tool> => {
  if (options.mode === "search") return searchTools;
  const actions = discovery.actions.flatMap((entry) =>
    inScope(options, entry) && (options.mode === "all" || upFront(entry))
      ? [actionTools.get(entry.tool) as McpSchema.Tool]
      : [],
  );
  if (options.mode === "all") {
    return [
      ...actions,
      ...discovery.commands.filter((entry) => inScope(options, entry)).map((entry) => toTool(entry.meta)),
    ];
  }
  const picked = [...agentPicks.values()]
    .filter(({ entry }) => inScope(options, entry))
    .map(({ entry, description }) => toTool(entry.meta, description));

  return [...actions, ...picked, ...searchTools];
};

/** Call a tool by name, as the connection lists it: anything not listed is unknown. */
export const callTool = (options: Options, name: string, payload: Readonly<Record<string, unknown>>) => {
  if (searchTools.some((tool) => tool.name === name)) {
    return options.mode === "all"
      ? Effect.succeed(text(`Unknown tool ${name}`, true))
      : callSearchTool(options, name, payload);
  }
  const entry = options.mode === "search" ? undefined : discovery.find(name);
  const listed =
    entry !== undefined && entry.tool === name && inScope(options, entry) && (options.mode === "all" || upFront(entry));

  return listed ? runEntry(options, entry, payload) : Effect.succeed(text(`Unknown tool ${name}`, true));
};

export const toolSource = (base: Options) =>
  McpServer.toolSource({
    list: Effect.map(connectionOptions(base), listTools),
    call: (name, payload) => Effect.flatMap(connectionOptions(base), (options) => callTool(options, name, payload)),
  });

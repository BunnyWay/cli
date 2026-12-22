/**
 * Discovery: what an interface can find, describe and run. Generated
 * commands and business-object actions are one list here, so `bunny search`,
 * `bunny schema` and MCP's `bunny_search` / `bunny_describe` / `bunny_run`
 * see what the CLI mounts and what MCP serves, never something else:
 *
 * - An action is mounted at its object's path plus its name. A generated
 *   command at the same path wins, unless the object `replaces` it: then the
 *   action stands in for it everywhere, and the command isn't listed.
 * - An action's input is the JSON Schema its MCP tool takes: the id when it
 *   targets one, each field's own Schema, and `dryRun` when it changes
 *   anything. A `local` field is the path the CLI reads.
 * - An action that needs something of the machine it runs on beyond what
 *   any server has (its IR `needs`: local files, programs, git, a browser)
 *   is CLI only: MCP neither lists nor runs it. Probing a public URL is fine.
 *   A host may offer more (the stdio server offers `vault`, connections saved
 *   on the person's own machine): `offeredWith` says what it can then run.
 */
import {
  availableFields,
  Catalogue,
  type CommandMeta,
  findCommand,
  idOrNameSchema,
  inputSchema,
  type JsonSchema,
  rank,
  type Searchable,
  type SearchHit,
  searchableCommand,
  toHit,
} from "@bunny.net/catalogue";
import { type Capability, REMOTE_CAPABILITIES, toolName } from "@bunny.net/ir";
import { Schema } from "effect";
import { type Action, type BusinessObject, offers } from "./business-object.ts";

/** What any interface can give an action, wherever it runs (`REMOTE_CAPABILITIES`). */
const ANY_SERVER: ReadonlySet<Capability> = new Set(REMOTE_CAPABILITIES);

/** The property every changing action's tool takes: plan, don't change. */
export const DRY_RUN = "dryRun";

/** A generated command, as discovery lists it. */
export interface CommandEntry extends Searchable {
  readonly kind: "command";
  readonly meta: CommandMeta;
  /** The command's group: what `--groups` narrows by. */
  readonly group: string;
}

/** A business object's action, as discovery lists it. */
export interface ActionEntry extends Searchable {
  readonly kind: "action";
  readonly object: BusinessObject;
  readonly action: Action;
  /** The object's first path segment: what `--groups` narrows by. */
  readonly group: string;
  /** The generated command it stands in for. */
  readonly replaces?: string;
  /**
   * The CLI runs it, a remote MCP server doesn't: it needs this machine (local files, programs, git, a browser,
   * the vault), or it takes a secret (a provider's credentials), which would pass through the agent's model.
   */
  readonly local: boolean;
  /** What it needs beyond any server's capabilities (`REMOTE_CAPABILITIES`): what a host must offer to run it. */
  readonly machine: ReadonlyArray<Capability>;
  /** It takes a secret field, so no MCP server runs it, whatever it offers. */
  readonly takesSecret: boolean;
  /**
   * It's a settings group's (`pullzones caching enable`). There are dozens, so MCP's agent mode
   * leaves them to `bunny_search` rather than loading them up front.
   */
  readonly settings: boolean;
}

export type Entry = CommandEntry | ActionEntry;

const jsonSchema = (schema: Schema.Top) => Schema.toJsonSchemaDocument(schema).schema as JsonSchema;

/** The JSON Schema an action takes: its MCP tool's input, and what `bunny schema` prints for it. */
export const actionInputSchema = (object: BusinessObject, action: Action): JsonSchema => {
  const properties: Record<string, JsonSchema> = {};
  const required: Array<string> = [];
  if (action.target === "one") {
    properties.id = idOrNameSchema(object.id.brand) ?? {
      ...jsonSchema(object.id.schema),
      description: `The ${object.singular}'s id`,
    };
    required.push("id");
  }
  for (const field of action.fields) {
    properties[field.key] = field.local
      ? // The CLI reads the path into the field's value; only it runs such an action.
        { type: "string", description: `${field.description}. A local ${field.local} path` }
      : { ...jsonSchema(field.schema), description: field.description };
    if (field.required) required.push(field.key);
  }
  if (!action.readOnly && !(DRY_RUN in properties)) {
    properties[DRY_RUN] = {
      type: "boolean",
      description: "Return the requests it would send, without changing anything. Reads still reach the API.",
    };
  }

  return { type: "object", properties, required, additionalProperties: false };
};

/** The JSON Schema of the document an action returns. */
export const actionOutputSchema = (action: Action): JsonSchema => jsonSchema(action.output);

/**
 * Whether an MCP server whose host offers `extra` beyond any server's
 * capabilities can run an entry: a command always; an action when it takes
 * no secret and needs nothing else.
 */
export const offeredWith = (entry: Entry, extra: ReadonlySet<Capability> = new Set()) =>
  entry.kind === "command" || (!entry.takesSecret && entry.machine.every((need) => extra.has(need)));

const actionEntry = (object: BusinessObject, action: Action): ActionEntry => {
  const path = [...object.path, action.name];
  const replaces = object.replaces?.[action.name];
  const machine = action.needs.filter((need) => !ANY_SERVER.has(need));
  const takesSecret = action.fields.some((field) => field.secret === true);

  return {
    kind: "action",
    object,
    action,
    path,
    tool: toolName(path),
    summary: action.summary,
    text: object.description,
    group: object.path[0] ?? "",
    readOnly: action.readOnly,
    destructive: action.destructive === true,
    ...(replaces ? { replaces } : {}),
    local: !offers(ANY_SERVER, action) || takesSecret,
    machine,
    takesSecret,
    settings: object.settings === true,
  };
};

/** Every mounted action and every command they don't replace, with lookups over them. */
export const discover = (objects: ReadonlyArray<BusinessObject>) => {
  // A generated command at (or below) an action's path wins, unless the object replaces it.
  const actions = objects
    .flatMap((object) => object.actions.map((action) => actionEntry(object, action)))
    .filter((entry) =>
      Catalogue.commands
        .filter((meta) => entry.path.every((segment, index) => meta.path[index] === segment))
        .every((meta) => meta.id === entry.replaces),
    );
  const replaced = new Set(actions.flatMap((entry) => (entry.replaces ? [entry.replaces] : [])));
  const commands: ReadonlyArray<CommandEntry> = Catalogue.commands
    .filter((meta) => !replaced.has(meta.id))
    .map((meta) => ({ kind: "command", meta, group: meta.group, ...searchableCommand(meta) }));
  const entries: ReadonlyArray<Entry> = [...actions, ...commands];

  /**
   * By tool name, path (`storage zones create`) or dotted id. A replaced
   * command's names find the action that stands in for it.
   */
  const find = (name: string): Entry | undefined => {
    const action = actions.find(
      (entry) =>
        entry.tool === name ||
        entry.path.join(" ") === name ||
        entry.path.join(".") === name ||
        (entry.replaces !== undefined && findCommand(name)?.id === entry.replaces),
    );
    if (action) return action;
    const meta = findCommand(name);

    return meta && !replaced.has(meta.id) ? commands.find((entry) => entry.meta === meta) : undefined;
  };

  /** Rank what `include` keeps for a free-text query. */
  const search = (
    query: string,
    options: { readonly limit?: number; readonly include?: (entry: Entry) => boolean } = {},
  ): ReadonlyArray<SearchHit> =>
    rank(options.include ? entries.filter(options.include) : entries, query, options.limit).map(toHit);

  return { actions, commands, entries, find, search };
};

export type Discovery = ReturnType<typeof discover>;

/**
 * What an entry takes and returns, for `bunny schema` and `bunny_describe`.
 * A command's body is slimmed (required and common fields) unless `full`.
 */
/**
 * Why an action isn't a tool: what it needs of this machine, whether it reads
 * or changes a database's rows (`sql`), and whether it takes a secret, which
 * would pass through the agent's model. No agent does any of those through MCP.
 */
const cliOnly = (needs: ReadonlyArray<Capability>, secrets: ReadonlyArray<string>) => {
  const machine = needs.filter((need) => need !== "sql");
  const parts = [
    ...(machine.length > 0 ? [`${machine.join(", ")} on this machine`] : []),
    ...(needs.includes("sql") ? ["sql on a database's rows"] : []),
    ...(secrets.length > 0 ? [`secrets (${secrets.join(", ")}) that would pass through the agent's model`] : []),
  ];
  // `vault` alone is the one need a local host can meet: `bunny mcp` over stdio offers it.
  const localOnly = secrets.length === 0 && needs.length > 0 && needs.every((need) => need === "vault");
  return localOnly
    ? `It needs ${parts.join(" and ")}, so only \`bunny mcp\` running on this machine (stdio) offers it as a tool`
    : `It needs ${parts.join(" and ")}, so it isn't an MCP tool`;
};

export const describeEntry = (
  entry: Entry,
  options: {
    readonly full?: boolean;
    /** What the host offers beyond any server's (the stdio server's `vault`): an action needing only that is a tool. */
    readonly offered?: ReadonlySet<Capability>;
  } = {},
) => {
  if (entry.kind === "command") {
    const meta = entry.meta;

    return {
      command: `bunny ${meta.path.join(" ")}`,
      tool: meta.tool,
      summary: meta.summary,
      request: `${meta.method} ${meta.httpPath}`,
      readOnly: meta.readOnly,
      destructive: meta.destructive,
      inputSchema: inputSchema(meta, { slim: options.full !== true }),
      response: meta.response && { defaultFields: meta.view, availableFields: availableFields(meta) },
    };
  }
  const { object, action } = entry;

  return {
    command: `bunny ${entry.path.join(" ")}`,
    // CLI only: no tool to name.
    ...(!offeredWith(entry, options.offered)
      ? {
          cliOnly: cliOnly(
            entry.machine.filter((need) => !options.offered?.has(need)),
            action.fields.filter((field) => field.secret === true).map((field) => field.key),
          ),
        }
      : { tool: entry.tool }),
    summary: action.summary,
    businessObject: object.singular,
    readOnly: action.readOnly,
    destructive: entry.destructive,
    ...(entry.replaces ? { replaces: entry.replaces } : {}),
    inputSchema: actionInputSchema(object, action),
    output: actionOutputSchema(action),
    ...(action.secrets?.length ? { withheldFromAgents: action.secrets } : {}),
  };
};

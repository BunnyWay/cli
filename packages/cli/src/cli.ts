import {
  buildInput,
  Catalogue,
  type ClientInput,
  CommandInputError,
  type CommandMeta,
  describeLookup,
  describeRequest,
  type FieldMeta,
  idOf,
  lookupBrand,
  type ParamMeta,
  send,
  shape,
  shownBodyFields,
} from "@bunny.net/catalogue";
import { CONFIG_FILE } from "@bunny.net/config";
import {
  type BusinessObject,
  businessObjects,
  describeEntry,
  discovery,
  linkedParam,
  linkedSections,
} from "@bunny.net/domain";
import { Data, Effect, FileSystem, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import pkg from "../package.json" with { type: "json" };
import { accountCommands } from "./account.ts";
import { withApi } from "./api.ts";
import { parseBody } from "./body.ts";
import { docsCommand, openCommand } from "./browse.ts";
import { gate, gateable } from "./confirm.ts";
import { deployCommand } from "./deploy.ts";
import { mcpCommand } from "./mcp.ts";
import { migrateCommand } from "./migrate.ts";
import { idQuestion, linkedId, namesToIds } from "./names.ts";
import { actionCommand } from "./objects.ts";
import { handled, printJson, printResult } from "./output.ts";
import { fallbackPrompt } from "./prompts.ts";
import { apiCommand } from "./raw.ts";
import { globalFlags } from "./settings.ts";
import { skillsCommand } from "./skills.ts";

/** `--all` and `--limit` read at most this many pages, then say the list is incomplete. */
const MAX_PAGES = 100;
const PAGE_SIZE = 100;

export class ListIncomplete extends Data.TaggedError("ListIncomplete")<{ readonly read: number }> {
  override get message() {
    return `Stopped after ${MAX_PAGES} pages (${this.read} items) and there are more`;
  }
  get hint() {
    return "Narrow the list with the command's search or filter flags, or use --limit.";
  }
}

/** Read pages until `limit` items, or every page with no limit. Returns one page holding them all. */
const readPages = (meta: CommandMeta, input: ClientInput, limit?: number) =>
  Effect.gen(function* () {
    // Most APIs page with `Items`, `TotalItems` and `perPage`; the IR names the others' fields (Stream's),
    // and for a list paged by cursor, where the next page starts (Magic Containers').
    const fields: NonNullable<NonNullable<CommandMeta["response"]>["paging"]> = meta.response?.paging ?? {
      items: "Items",
      total: "TotalItems",
      size: "perPage",
    };
    const items: unknown[] = [];
    const query = input.query ?? {};
    const perPage = (query[fields.size] as number | undefined) ?? Math.min(limit ?? PAGE_SIZE, PAGE_SIZE);
    let total: number | undefined;
    let cursor: string | undefined;
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) return yield* new ListIncomplete({ read: items.length });
      const where = fields.cursor ? (cursor ? { [fields.cursor]: cursor } : {}) : { page };
      const result = (yield* send(meta, { ...input, query: { ...query, ...where, [fields.size]: perPage } })) as Record<
        string,
        unknown
      >;
      const pageItems = (result[fields.items] as ReadonlyArray<unknown> | undefined) ?? [];
      items.push(...pageItems);
      const counted = fields.total
        .split(".")
        .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], result);
      total = typeof counted === "number" ? counted : total;
      const next = fields.next ? result[fields.next] : undefined;
      // A cursor says whether there's more; without one, `HasMoreItems`, else the total.
      const more = fields.cursor
        ? typeof next === "string" && next !== "" && next !== cursor
        : typeof result.HasMoreItems === "boolean"
          ? result.HasMoreItems
          : total !== undefined && items.length < total;
      if (typeof next === "string") cursor = next;
      const enough = limit !== undefined && items.length >= limit;
      if (enough || !more || pageItems.length === 0) {
        const kept = limit !== undefined ? items.slice(0, limit) : items;

        // The total where the API puts it: a dotted path (`meta.totalItems`) is nested, as the answer has it.
        const [first, ...rest] = fields.total.split(".").reverse();
        const counted = rest.reduce<Record<string, unknown>>((inner, key) => ({ [key]: inner }), {
          [first as string]: total ?? items.length,
        });
        return {
          [fields.items]: kept,
          ...counted,
          HasMoreItems: kept.length < (total ?? kept.length),
        };
      }
    }
  });

/** The question a gate asks: "Delete Pull Zone 123? This can't be undone." */
const gateQuestion = (meta: CommandMeta, input: ClientInput) => {
  const ids = Object.values(input.path ?? {})
    .filter((value) => value !== null && value !== undefined)
    .map(String);

  return `${meta.summary}${ids.length > 0 ? ` ${ids.join(" ")}` : ""}? This can't be undone.`;
};

/**
 * Parts of a help line joined as sentences. Spec descriptions may end with a
 * full stop already and may wrap over several lines; help is one line.
 */
export const sentences = (parts: ReadonlyArray<string | undefined>) =>
  parts
    .map((part) => (part ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((part, index, all) => (index < all.length - 1 ? part.replace(/[.\s]+$/, "") : part))
    .join(". ");

const help = (field: FieldMeta) =>
  sentences([
    field.description,
    field.enumNames ? `One of: ${field.enumNames.join(", ")}` : field.enum ? `One of: ${field.enum.join(", ")}` : "",
    field.format === "date-time" ? "ISO 8601 date-time" : "",
    field.type === "array" ? "Comma separated" : "",
  ]);

const askFor = (meta: CommandMeta, field: FieldMeta) => meta.prompts?.ask.find((ask) => ask.name === field.name);

const toFlag = (meta: CommandMeta, field: FieldMeta, name = field.flag) => {
  // Integer enums are typed as strings so `--type CNAME` works; buildInput maps names to values.
  const base: Flag.Flag<unknown> =
    field.enumNames || field.type === "string" || field.type === "array"
      ? Flag.String(name)
      : field.type === "integer"
        ? Flag.Int(name)
        : field.type === "number"
          ? Flag.Finite(name)
          : Flag.Boolean(name);

  // Booleans parse `--no-x` as false; say so, or nobody finds it. A field named for the negative
  // (`DisableCookies`) is turned off by its opposite instead (`--enable-cookies`), so nothing stacks.
  const negatable = field.type === "boolean";
  const negation = negatable ? field.negation : undefined;
  const flag = negation ? base.pipe(Flag.withNegation(negation)) : base;
  const described = flag.pipe(
    Flag.withDescription(
      negatable
        ? `${help(field)} (${negation ? `opposite: --${negation}` : `--no-${name} sends false`})`.trim()
        : help(field),
    ),
  );
  const ask = askFor(meta, field);
  // Prompt first, then optional: a missing flag asks when it can, and is simply absent when it can't.
  const prompted = ask ? described.pipe(Flag.withFallbackPrompt(fallbackPrompt(meta, field, ask))) : described;

  return prompted.pipe(Flag.optional);
};

const toArgument = (meta: CommandMeta, field: ParamMeta) => {
  // An id that takes a name (a DNS zone's domain) is text; names.ts swaps it for the id.
  const named = lookupBrand(field.brand) !== undefined;
  // The only id of a command, of a brand bunny.jsonc links: left out, it's the project's.
  const linked = linkedParam(meta)?.name === field.name;
  const sections = linked ? linkedSections(field.brand) : [];
  const base: Argument.Argument<unknown> =
    field.type === "integer" && !field.enumNames && !named ? Argument.Int(field.flag) : Argument.String(field.flag);
  const description = sentences([
    describeLookup(field.brand),
    help(field) || field.name,
    linked ? `Default: the one ${CONFIG_FILE} links in ${sections.join(" or ")}` : undefined,
  ]);
  const described = base.pipe(Argument.withDescription(description));
  const ask = askFor(meta, field);
  const prompted =
    named || linked
      ? described.pipe(Argument.withFallbackPrompt(idQuestion(field.brand, sections, ask?.message)))
      : ask
        ? described.pipe(Argument.withFallbackPrompt(fallbackPrompt(meta, field, ask)))
        : described;

  return linked ? (prompted.pipe(Argument.optional) as Argument.Argument<unknown>) : prompted;
};

/** Prompted flags first, in the overlay's order, so questions come in the order a person expects. */
const byAskOrder = (meta: CommandMeta) => {
  const order = new Map(meta.prompts?.ask.map((ask, index) => [ask.name, index]));

  return (a: FieldMeta, b: FieldMeta) =>
    (order.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.name) ?? Number.MAX_SAFE_INTEGER);
};

const readBytes = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return yield* fs
      .readFile(file)
      .pipe(Effect.mapError(() => new CommandInputError({ message: `Cannot read ${file}` })));
  });

const unwrap = (value: unknown) => (Option.isOption(value) ? Option.getOrUndefined(value) : value);

/**
 * One generated leaf: path params are positionals, query params and scalar body fields are flags.
 * A large body shows only the fields its overlay lists (`shownBodyFields`); the rest go in `--body`.
 */
const leaf = (name: string, meta: CommandMeta) => {
  const config: Record<string, Flag.Flag<unknown> | Argument.Argument<unknown>> = {};
  const inputs = [
    ...meta.params.map((field) => ({
      key: `param:${field.name}`,
      field,
      path: field.in === "path" && !field.detached,
    })),
    ...shownBodyFields(meta.body).map((field) => ({ key: `field:${field.name}`, field, path: false })),
  ].sort((a, b) => byAskOrder(meta)(a.field, b.field));
  for (const { key, field, path } of inputs) {
    config[key] = path ? toArgument(meta, field as ParamMeta) : toFlag(meta, field);
  }
  // A body that isn't JSON (a video upload) is a file's bytes.
  const binary = meta.body?.contentType !== undefined;
  if (binary) {
    config.$file = Flag.String("file").pipe(
      Flag.withDescription("Path of the file to send"),
      Flag.optional,
    ) as Flag.Flag<unknown>;
  } else if (meta.body) {
    const total = Object.keys(meta.body.schema.properties ?? {}).length;
    const unflagged = total - shownBodyFields(meta.body).length;
    config.$body = Flag.String("body").pipe(
      Flag.withDescription(
        unflagged > 0
          ? `Request body as JSON, @file.json, or - for standard input: any of its ${total} fields, ${unflagged} of them without a flag (\`bunny schema ${meta.path.join(" ")}\` lists them). Body flags are merged on top.`
          : "Request body as JSON, @file.json, or - for standard input. Body flags are merged on top.",
      ),
      Flag.optional,
    ) as Flag.Flag<unknown>;
  }
  config.$dryRun = Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Print the request instead of sending it"),
    Flag.withDefault(false),
  ) as Flag.Flag<unknown>;
  const taken = new Set([...meta.params, ...shownBodyFields(meta.body)].map((field) => field.flag));
  if (meta.response && !taken.has("fields")) {
    config.$fields = Flag.String("fields").pipe(
      Flag.withDescription(
        `Response fields, comma separated${meta.view ? `. Default: ${meta.view.join(", ")}` : ""}. Dotted paths reach into arrays.`,
      ),
      Flag.optional,
    ) as Flag.Flag<unknown>;
  }
  const paged =
    meta.response?.shape === "page" &&
    meta.params.some((param) => param.name === (meta.response?.paging?.cursor ?? "page")) &&
    !taken.has("all");
  if (paged) {
    // A list whose page size is itself `limit` (Magic Containers') keeps that flag: `--all` reads every page.
    if (!taken.has("limit")) {
      config.$limit = Flag.Int("limit").pipe(
        Flag.withDescription("Read pages until this many items"),
        Flag.optional,
      ) as Flag.Flag<unknown>;
    }
    config.$all = Flag.Boolean("all").pipe(
      Flag.withDescription(`Read every page (up to ${MAX_PAGES})`),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  }
  if (meta.destructive && !taken.has("force")) {
    config.$force = Flag.Boolean("force").pipe(
      Flag.withDescription("Don't ask for confirmation. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  }
  if (meta.response && !taken.has("full")) {
    config.$full = Flag.Boolean("full").pipe(
      Flag.withDescription("Print the whole response, unshaped"),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  }

  return Command.make(name, config, (parsed: Record<string, unknown>) =>
    Effect.gen(function* () {
      // 1. Gather: positionals and flags into an invocation, keyed by wire name.
      const params: Record<string, unknown> = {};
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        const [kind, wire] = key.split(":") as [string, string];
        const unwrapped = unwrap(value);
        if (unwrapped === undefined) continue;
        if (kind === "param") params[wire] = unwrapped;
        if (kind === "field") fields[wire] = unwrapped;
      }
      const rawBody = unwrap(parsed.$body) as string | undefined;
      const file = unwrap(parsed.$file) as string | undefined;
      const fromJson = rawBody ? yield* parseBody(rawBody) : file ? yield* readBytes(file) : undefined;
      const body =
        Object.keys(fields).length > 0 ? { ...((fromJson as object | undefined) ?? {}), ...fields } : fromJson;

      // An id left out is the one bunny.jsonc links; an id given by name is looked up (a read, so dry runs do it too).
      if (meta.destructive && parsed.$dryRun !== true) {
        yield* gateable(`bunny ${meta.path.join(" ")}`, parsed.$force === true);
      }
      const invocation = yield* namesToIds(meta, { params, body });
      const linked = linkedParam(meta);
      if (linked && invocation.params[linked.name] === undefined) {
        const id = yield* linkedId(linked.brand, linkedSections(linked.brand), linked.flag);
        (invocation.params as Record<string, unknown>)[linked.name] = idOf(linked.brand, id);
      }

      // 2. Decode: through the command's input codec.
      const input = yield* buildInput(meta, invocation);

      // 3. Decide: a dry run stops here; destructive commands ask, or need --force.
      if (parsed.$dryRun === true) return yield* printJson(describeRequest(meta, input));
      if (meta.destructive) {
        yield* gate(`bunny ${meta.path.join(" ")}`, gateQuestion(meta, input), parsed.$force === true);
      }

      // 4. Run
      const limit = unwrap(parsed.$limit) as number | undefined;
      const result = yield* withApi(
        paged && (limit !== undefined || parsed.$all === true) ? readPages(meta, input, limit) : send(meta, input),
      );

      // 5. Encode: the response into a document (default fields, enum names).
      const fieldList = unwrap(parsed.$fields) as string | undefined;
      const document = shape(meta, result, {
        fields: fieldList ? fieldList.split(",").map((field) => field.trim()) : undefined,
        full: parsed.$full === true,
      });

      // 6. Present
      return yield* printResult(document);
    }).pipe(handled),
  ).pipe(
    Command.withDescription(meta.description ? `${meta.summary}\n\n${meta.description}` : meta.summary),
    Command.withShortDescription(meta.summary),
  );
};

interface Node {
  readonly children: Map<string, Node>;
  meta?: CommandMeta;
  /** Business objects mounted here: their actions become this node's subcommands. */
  objects?: Array<BusinessObject>;
}

const buildTree = (commands: ReadonlyArray<CommandMeta>) => {
  const root: Node = { children: new Map() };
  for (const meta of commands) {
    let node = root;
    for (const segment of meta.path) {
      const next = node.children.get(segment) ?? { children: new Map() };
      node.children.set(segment, next);
      node = next;
    }
    node.meta = meta;
  }

  return root;
};

/** Put each business object at its path, making the nodes on the way. */
const mountObjects = (root: Node, objects: ReadonlyArray<BusinessObject>) => {
  for (const object of objects) {
    let node = root;
    for (const segment of object.path) {
      const next = node.children.get(segment) ?? { children: new Map() };
      node.children.set(segment, next);
      node = next;
    }
    node.objects = [...(node.objects ?? []), object];
  }

  return root;
};

const groupDescriptions = new Map([
  ...Catalogue.groups.map((group) => [group.name, group.description] as const),
  ...Object.entries(Catalogue.sections),
]);

const toCommand = (name: string, node: Node, prefix: ReadonlyArray<string>): Command.Command.Any => {
  if (node.meta && node.children.size === 0) {
    return leaf(name, node.meta);
  }
  const path = [...prefix, name];
  const objects = node.objects ?? [];
  // What discovery mounts here: generated commands win, unless an action `replaces` one and stands in for it.
  const mounted = discovery.actions.filter((entry) => objects.includes(entry.object));
  const replaced = new Set(mounted.flatMap((entry) => (entry.replaces ? [entry.replaces] : [])));
  const generated = [...node.children].filter(([, child]) => !(child.meta && replaced.has(child.meta.id)));
  const actions = mounted.map((entry) => actionCommand(entry.object, entry.action));
  const children = [...generated.map(([child, childNode]) => toCommand(child, childNode, path)), ...actions];

  return Command.make(name).pipe(
    Command.withDescription(
      groupDescriptions.get(path.join(" ")) ?? objects[0]?.description ?? `${path.join(" ")} commands`,
    ),
    Command.withSubcommands(children),
  );
};

// Hand-written commands: the agent-facing affordances on top of generated ones.

const searchCommand = Command.make(
  "search",
  { query: Argument.String("query").pipe(Argument.variadic(), Argument.withDescription("What you want to do")) },
  ({ query }) => printJson(discovery.search(query.join(" "))),
).pipe(
  Command.withDescription(
    "Find the command for a task, generated or a business object's action, e.g. `bunny search purge cache`",
  ),
);

const schemaCommand = Command.make(
  "schema",
  { command: Argument.String("command").pipe(Argument.variadic(), Argument.withDescription("Command path or tool")) },
  ({ command }) =>
    Effect.gen(function* () {
      const entry = discovery.find(command.join(" ")) ?? discovery.find(command.join("."));
      if (!entry) {
        return yield* new CommandInputError({
          message: `Unknown command "${command.join(" ")}". Find one with \`bunny search <what you want to do>\`.`,
        });
      }

      return yield* printJson(describeEntry(entry, { full: true }));
    }).pipe(handled),
).pipe(
  Command.withDescription(
    "Print what a command or action takes (the JSON Schema its MCP tool uses) and what it returns",
  ),
);

const tree = mountObjects(buildTree(Catalogue.commands), businessObjects);

export const bunny = Command.make("bunny").pipe(
  Command.withDescription("The bunny.net CLI: every API as a command, plus deploys and an MCP server"),
  Command.withGlobalFlags(globalFlags),
  Command.withSubcommands([
    ...[...tree.children].map(([name, node]) => toCommand(name, node, [])),
    deployCommand,
    migrateCommand,
    ...accountCommands,
    searchCommand,
    schemaCommand,
    apiCommand,
    openCommand,
    docsCommand,
    mcpCommand,
    skillsCommand,
  ]),
);

export const run = Command.run(bunny, { version: pkg.version });

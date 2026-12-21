/**
 * The generator's checks on commands: their groups, bodies, names, flags,
 * MCP tool names, and the overlay entries that name a command by id. Each
 * takes what it reads and returns its problems, in the order the generator
 * met them; `generate.ts` fails on the first. Tested in `commands.test.ts`.
 */
import { type CommandMeta, type GroupMeta, type IdBrand, MAX_BODY_FIELDS, MAX_TOOL_NAME } from "@bunny.net/ir";
import type { PromptOverlay } from "../overlay/index.ts";
import { modelFieldsOf, type Schema } from "./spec.ts";

/**
 * A group's docs and dashboard page: an https URL, a path on the dashboard. Tags that share a group
 * share both, so two that disagree fail.
 */
export function checkGroup(group: GroupMeta, before: GroupMeta | undefined): ReadonlyArray<string> {
  const where = `groups "${group.name}"`;
  const problems: Array<string> = [];
  if (group.docs !== undefined && !/^https:\/\/[^\s]+$/.test(group.docs)) {
    problems.push(`${where}: docs "${group.docs}" isn't an https URL`);
  }
  if (group.dashboard !== undefined && !/^\/[^\s{}]*$/.test(group.dashboard)) {
    problems.push(`${where}: dashboard "${group.dashboard}" isn't a path on the dashboard, like /scripts`);
  }
  for (const key of ["docs", "dashboard"] as const) {
    if (before && before[key] !== group[key]) {
      problems.push(
        `${where}: two of its tags give different ${key} (${before[key]}, ${group[key]}): declare the group once and share it`,
      );
    }
  }
  return problems;
}

/**
 * A body's `bodyFields` entry names optional fields it has; a body with more than `MAX_BODY_FIELDS`
 * fields has one; and every field `prompts` asks for in a body with one is among those it shows.
 */
export function checkBodyFields(body: {
  readonly id: string;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required: ReadonlySet<string>;
  /** Its `bodyFields` entry. */
  readonly common: ReadonlyArray<string> | undefined;
  /** The overlay file owning its tag, for the message. */
  readonly owner: string;
  /** What its `prompts` entry asks for. */
  readonly ask: PromptOverlay["ask"];
}): ReadonlyArray<string> {
  const { id, properties, required, common, owner } = body;
  const problems: Array<string> = [];
  for (const name of common ?? []) {
    if (!(name in properties)) {
      problems.push(`bodyFields["${id}"] names "${name}", which the request body does not have`);
    } else if (required.has(name))
      problems.push(`bodyFields["${id}"] names "${name}", which is required, so always shown`);
  }
  // A big body lists what it shows up front: its only body flags, and an agent's slim schema.
  const count = Object.keys(properties).length;
  if (!common && count > MAX_BODY_FIELDS) {
    problems.push(
      `${id}'s body has ${count} fields, so it would have a flag for each. List the ones people set ` +
        `in ${owner ? `generator/overlay/${owner}` : "its product's overlay file"}: bodyFields: { "${id}": ["Name", ...] }. The rest stay ` +
        `reachable through --body, and settings people change often belong in a settings group.`,
    );
  }
  const shown = new Set([...required, ...(common ?? [])]);
  for (const ask of common ? body.ask : []) {
    const name = typeof ask === "string" ? ask : ask.field;
    if (name in properties && !shown.has(name)) {
      problems.push(`prompts["${id}"] asks for "${name}", which has no flag: add it to bodyFields["${id}"]`);
    }
  }
  return problems;
}

/** Two operations can't end up with the same command name. */
export function checkDuplicateCommand(
  commands: ReadonlyArray<Pick<CommandMeta, "id">>,
  path: ReadonlyArray<string>,
  operationId: string,
): ReadonlyArray<string> {
  const id = path.join(".");
  return commands.some((command) => command.id === id)
    ? [`Duplicate command "${path.join(" ")}" for ${operationId}. Name it in the overlay.`]
    : [];
}

/**
 * The naming gate: every command is named in its product's overlay, or listed in its `unnamed` while
 * the team decides. `problems` is `namingProblems`' answer (naming.ts); this is the one failure it makes.
 */
export function namingGate(problems: ReadonlyArray<string>): ReadonlyArray<string> {
  return problems.length > 0
    ? [
        `${problems.length} naming problem${problems.length === 1 ? "" : "s"} (see docs/overlay.md, "Name a command"):\n- ${problems.join("\n- ")}`,
      ]
    : [];
}

/** Effect's built-ins, the CLI's global settings, and what every generated leaf adds. */
export const RESERVED_FLAGS = [
  "help",
  "version",
  "wizard",
  "completions",
  "log-level",
  "output",
  "profile",
  "api-key",
  "verbose",
  "timeout",
  "dry-run",
];

/** A business-object action's flag can't be one the CLI adds to every command (`--timeout`, `--output`). */
export function checkActionFlags(
  objects: ReadonlyArray<{
    readonly path: ReadonlyArray<string>;
    readonly actions: ReadonlyArray<{
      readonly name: string;
      readonly fields: ReadonlyArray<{ readonly flag: string }>;
    }>;
  }>,
): ReadonlyArray<string> {
  const reserved = new Set(RESERVED_FLAGS);
  return objects.flatMap((object) =>
    object.actions.flatMap((action) =>
      action.fields
        .filter((field) => reserved.has(field.flag))
        .map(
          (field) =>
            `bunny ${[...object.path, action.name].join(" ")} --${field.flag} is the CLI's own --${field.flag}; name the field something else in the overlay`,
        ),
    ),
  );
}

/** Each `flags` entry renames an input its command has, to something else. */
export function checkFlagRenames(
  commands: ReadonlyArray<CommandMeta>,
  renames: Readonly<Record<string, Readonly<Record<string, string>>>>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [id, names] of Object.entries(renames)) {
    const command = commands.find((each) => each.id === id);
    if (!command) {
      problems.push(`flags names "${id}", which is not a command`);
      continue;
    }
    for (const [name, flag] of Object.entries(names)) {
      const field = [...command.params, ...(command.body?.fields ?? [])].find((each) => each.name === name);
      if (!field) problems.push(`flags["${id}"] renames "${name}", which is not an input of ${id}`);
      else if (field.flag === flag) problems.push(`flags["${id}"] renames "${name}" to its own name`);
    }
  }
  return problems;
}

/**
 * Every generated command's flags must be distinct, from each other and from the flags the CLI adds
 * itself. Effect's CLI refuses a duplicate only when that command is parsed, so without this a clash
 * ships as a command that crashes, even on --help. Run after the `flags` renames.
 */
export function checkFlagClashes(commands: ReadonlyArray<CommandMeta>): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const command of commands) {
    const reserved = [...RESERVED_FLAGS, command.body?.contentType ? "file" : command.body ? "body" : undefined];
    const owners = new Map<string, string>();
    for (const name of reserved) if (name) owners.set(name, `the CLI's own --${name}`);
    const inputs = [
      ...command.params.filter((param) => param.in !== "path" || param.detached),
      ...(command.body?.fields ?? []),
    ];
    for (const field of inputs) {
      const owner = owners.get(field.flag);
      if (owner) {
        problems.push(
          `${command.id}: input "${field.name}" becomes --${field.flag}, which is already ${owner}. ` +
            `Rename it in its product overlay: flags: { "${command.id}": { ${field.name}: "..." } }`,
        );
        break;
      }
      owners.set(field.flag, `input "${field.name}"`);
    }
  }
  return problems;
}

/** Each `sections` entry describes a path some command or business-object action is under. */
export function checkSections(
  sections: Readonly<Record<string, string>>,
  paths: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<string> {
  return Object.keys(sections).flatMap((path) =>
    paths.some((each) => each.join(" ").startsWith(`${path} `))
      ? []
      : [`sections["${path}"] describes a path with no commands under it`],
  );
}

/** A listing to pick from: a read command whose model has the value field and the title's fields. */
export function checkChoicesFrom(
  where: string,
  choices: { readonly from: string; readonly value: string; readonly title: string },
  commands: ReadonlyArray<CommandMeta>,
  schemas: Readonly<Record<string, Schema>>,
): ReadonlyArray<string> {
  const source = commands.find((other) => other.id === choices.from);
  const model = source?.response?.model;
  if (!source?.readOnly || !model) {
    return [`${where} takes choices from "${choices.from}", which is not a read command`];
  }
  const titleFields = choices.title.includes("{")
    ? [...choices.title.matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string)
    : [choices.title];
  const fields = modelFieldsOf(schemas, model);
  for (const key of [choices.value, ...titleFields]) {
    if (!fields.includes(key)) return [`${where} uses "${key}", which ${model} does not have`];
  }
  return [];
}

/**
 * The overlay's questions: each names a command and one of its flags or arguments, takes choices
 * from a listing that has the fields it uses, and doesn't list choices for an id its lookup picks.
 */
export function checkPrompts(
  prompts: Readonly<Record<string, PromptOverlay>>,
  commands: ReadonlyArray<CommandMeta>,
  schemas: Readonly<Record<string, Schema>>,
  brands: ReadonlyArray<IdBrand>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [id, overlay] of Object.entries(prompts)) {
    const command = commands.find((each) => each.id === id);
    if (!command) {
      problems.push(`prompts names "${id}", which is not a command`);
      continue;
    }
    const fields = [...command.params, ...(command.body?.fields ?? [])];
    for (const entry of overlay.ask) {
      const ask = typeof entry === "string" ? { field: entry, choices: undefined } : entry;
      if (!fields.some((field) => field.name === ask.field)) {
        problems.push(`prompts["${id}"] asks for "${ask.field}", which is not a flag or argument`);
        continue;
      }
      if (ask.choices) {
        const found = checkChoicesFrom(`prompts["${id}"].${ask.field}`, ask.choices, commands, schemas);
        if (found.length > 0) {
          problems.push(...found);
          continue;
        }
      }
      const brand = command.params.find((param) => param.name === ask.field)?.brand;
      if (ask.choices && brands.some((each) => each.name === brand && each.lookup)) {
        problems.push(
          `prompts["${id}"].${ask.field} lists choices, but ${brand} has a lookup that picks one already: drop choices`,
        );
      }
    }
  }
  return problems;
}

/** `undeclaredBodies`, `withheldBodies` and `agentTools` name commands; a withheld body is one the command takes. */
export function checkCommandLists(
  commands: ReadonlyArray<CommandMeta>,
  overlay: {
    readonly undeclaredBodies: ReadonlyArray<string>;
    readonly withheldBodies: ReadonlyArray<string>;
    readonly agentTools: Readonly<Record<string, string>>;
  },
): ReadonlyArray<string> {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const problems: Array<string> = [];
  for (const id of overlay.undeclaredBodies) {
    if (!byId.has(id)) problems.push(`undeclaredBodies names "${id}", which is not a command`);
  }
  for (const id of overlay.withheldBodies) {
    const command = byId.get(id);
    if (!command) problems.push(`withheldBodies names "${id}", which is not a command`);
    else if (!command.body) problems.push(`withheldBodies names "${id}", which takes no body`);
  }
  for (const id of Object.keys(overlay.agentTools)) {
    if (!byId.has(id)) problems.push(`agentTools names "${id}", which is not a command`);
  }
  return problems;
}

/**
 * `undeclaredRequestBodies` names commands whose spec declares no request body, each with a content
 * type. Once the spec declares the body, the entry is stale and goes.
 */
export function checkUndeclaredRequestBodies(
  commands: ReadonlyArray<CommandMeta>,
  undeclared: Readonly<Record<string, string>>,
  declared: ReadonlySet<string>,
): ReadonlyArray<string> {
  const ids = new Set(commands.map((command) => command.id));
  return Object.entries(undeclared).flatMap(([id, contentType]) =>
    !ids.has(id)
      ? [`undeclaredRequestBodies names "${id}", which is not a command`]
      : declared.has(id)
        ? [`undeclaredRequestBodies names "${id}", whose spec declares its body now: remove the entry`]
        : !/^[\w.+-]+\/[\w.+-]+$/.test(contentType)
          ? [`undeclaredRequestBodies gives "${id}" the content type "${contentType}", which isn't one`]
          : [],
  );
}

/**
 * `destructive` adds commands that destroy or invalidate something without an HTTP DELETE: resetting
 * a key, purging a cache. Not a read, and not a delete, which is destructive already.
 */
export function checkDestructive(
  commands: ReadonlyArray<CommandMeta>,
  destructive: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  // One listed twice is destructive already the second time.
  const marked = new Set<string>();
  for (const id of destructive) {
    const command = commands.find((each) => each.id === id);
    if (!command) problems.push(`destructive names "${id}", which is not a command`);
    else if (command.readOnly) problems.push(`destructive names "${id}", which only reads`);
    else if (command.destructive || marked.has(id))
      problems.push(`destructive names "${id}", which is a delete and destructive already`);
    marked.add(id);
  }
  return problems;
}

/**
 * `changingReads` names GETs that change something (a spec smell the API can't drop): requesting a
 * certificate. Each must be a GET, named once, so the generator can treat it as a write.
 */
export function checkChangingReads(
  commands: ReadonlyArray<CommandMeta>,
  changingReads: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const id of changingReads) {
    const command = commands.find((each) => each.id === id);
    if (!command) problems.push(`changingReads names "${id}", which is not a command`);
    else if (command.method !== "GET")
      problems.push(`changingReads names "${id}", a ${command.method}, which is a write already`);
    else if (seen.has(id)) problems.push(`changingReads names "${id}" twice`);
    seen.add(id);
  }
  return problems;
}

/**
 * `idempotent` marks POST and PATCH commands safe to send twice, so clients retry them. Not a read
 * (retried already), not a GET, PUT or DELETE (idempotent by their method), and not listed twice.
 */
export function checkIdempotent(
  commands: ReadonlyArray<CommandMeta>,
  idempotent: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const marked = new Set<string>();
  for (const id of idempotent) {
    const command = commands.find((each) => each.id === id);
    const method = command?.method.toUpperCase();
    if (!command) problems.push(`idempotent names "${id}", which is not a command`);
    else if (command.readOnly) problems.push(`idempotent names "${id}", which only reads and is retried already`);
    else if (method !== "POST" && method !== "PATCH")
      problems.push(`idempotent names "${id}", a ${method}, which is idempotent already`);
    else if (marked.has(id)) problems.push(`idempotent names "${id}" twice`);
    marked.add(id);
  }
  return problems;
}

/** MCP clients refuse long tool names: name the command shorter in the owning overlay's `commands`. */
export function checkToolNames(tools: ReadonlyArray<string>): ReadonlyArray<string> {
  return tools.flatMap((tool) =>
    tool.length > MAX_TOOL_NAME
      ? [
          `${tool} is ${tool.length} characters; MCP clients refuse tool names over ${MAX_TOOL_NAME}. Name it in the overlay.`,
        ]
      : [],
  );
}

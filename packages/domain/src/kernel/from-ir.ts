/**
 * From a business object in the IR to the `BusinessObject` the interfaces
 * mount. The IR holds everything data can say (fields, defaults, questions,
 * rules, invariants, choices, env, secrets), and the generator turns the
 * typed part into Schemas (`generated/inputs.ts`): each action's input, each
 * object's id. The rest is code, registered here by the name the IR uses:
 * the use case an action runs, its output Schema, choices worked out from
 * earlier answers, and rules too odd for clauses.
 *
 * Handlers are typed by the generated Schemas: `storage.create` takes the
 * `StorageZonesCreateInput` the interfaces decoded, so a handler that
 * expects anything else doesn't compile. A name the IR uses that nothing
 * registers fails on load, not on use.
 */
import { CommandInputError, findCommand, run } from "@bunny.net/catalogue";
import type * as Ir from "@bunny.net/ir";
import { Effect, Schema } from "effect";
import {
  type ActionTypes,
  actionInputs,
  type ChoiceTypes,
  choiceInputs,
  type GeneratedTypes,
  objectIds,
  objectIdTypes,
  type ReadTypes,
} from "../generated/inputs.ts";
import type {
  Action,
  BusinessObject,
  Choice,
  Choices,
  DomainFailure,
  Field,
  Ports,
  RemotePorts,
} from "./business-object.ts";
import { type CodeRule, holds, rules } from "./input.ts";
import type { PortsFor } from "./ports/index.ts";

export { holds } from "./input.ts";

/** The answers gathered so far, before they're decoded: what a question's `when` and choices see. */
type Answers = Readonly<Record<string, unknown>>;

/** What a handler is told: the object and action it runs for, as the IR declares them. */
export interface HandlerContext {
  readonly object: Ir.BusinessObject;
  readonly action: Ir.ObjectAction;
}

/**
 * The use case behind the actions naming `K`: their decoded id and input in,
 * the result out. It may reach bunny.net's ports, and the local ports its
 * actions' `needs` open, no others: `sites.deploy` needs `git` and `probe`,
 * so its use case may read git and probe the edge; `storage.create` needs
 * nothing local, so a `Process` in its requirements doesn't compile.
 */
export type ActionHandler<K extends keyof ActionTypes> = (
  context: HandlerContext,
  id: ActionTypes[K]["id"],
  input: ActionTypes[K]["input"],
) => Effect.Effect<unknown, DomainFailure, RemotePorts | PortsFor<ActionTypes[K]["needs"]>>;

/** Deploy's read: the object by its id, as its `deploy.document` Schema types it. */
export type ReadHandler<K extends keyof ReadTypes> = (
  id: ReadTypes[K],
) => Effect.Effect<unknown, DomainFailure, RemotePorts>;

/** An output made on demand for deploy (a database token), from the object's id. */
export type GeneratedHandler<K extends keyof GeneratedTypes> = (
  id: GeneratedTypes[K],
) => Effect.Effect<string, DomainFailure, RemotePorts>;

/** Choices worked out from the answers a question `uses`, decoded with their defaults. */
export type ChoicesHandler<K extends keyof ChoiceTypes> = (input: ChoiceTypes[K]) => Choices;

/** Code the IR refers to by name. Each business object folder exports its part. */
export interface Handlers {
  /** Output Schemas, fixed or built from the object (a settings group's options). */
  readonly outputs?: Readonly<Record<string, Schema.Top | ((object: Ir.BusinessObject) => Schema.Top)>>;
  /** Use cases by the name actions give (`storage.create`), each typed by the actions that name it. */
  readonly actions?: { readonly [K in keyof ActionTypes]?: ActionHandler<K> };
  /** Choices worked out from the answers so far: `storage.main-regions`. */
  readonly choices?: { readonly [K in keyof ChoiceTypes]?: ChoicesHandler<K> };
  /** Rules across fields that clauses can't express, checked after the data rules. Returns the problem, if any. */
  readonly rules?: Readonly<Record<string, CodeRule>>;
  /** Deploy's reads, by the name `deploy.read` gives (`scripts.deployed`). */
  readonly reads?: { readonly [K in keyof ReadTypes]?: ReadHandler<K> };
  /** Deploy's generated outputs, by the name `deploy.generated` gives (`databases.token`). */
  readonly generated?: { readonly [K in keyof GeneratedTypes]?: GeneratedHandler<K> };
}

/** Every part, with any name: what `fromIr` looks names up in. */
interface Registry {
  readonly outputs: Readonly<Record<string, Schema.Top | ((object: Ir.BusinessObject) => Schema.Top)>>;
  readonly actions: Readonly<
    Record<
      string,
      (context: HandlerContext, id: unknown, input: unknown) => Effect.Effect<unknown, DomainFailure, Ports>
    >
  >;
  readonly choices: Readonly<Record<string, (input: unknown) => Choices>>;
  readonly rules: Readonly<Record<string, CodeRule>>;
  readonly reads: Readonly<Record<string, (id: unknown) => Effect.Effect<unknown, DomainFailure, Ports>>>;
  readonly generated: Readonly<Record<string, (id: unknown) => Effect.Effect<string, DomainFailure, Ports>>>;
}

/** Put the folders' handlers together; a name registered twice is a mistake. */
export const mergeHandlers = (...parts: ReadonlyArray<Handlers>): Registry => {
  const merged = { outputs: {}, actions: {}, choices: {}, rules: {}, reads: {}, generated: {} } as Record<
    keyof Registry,
    Record<string, unknown>
  >;
  for (const part of parts) {
    for (const [kind, entries] of Object.entries(part) as Array<[keyof Registry, Record<string, unknown>]>) {
      for (const [name, handler] of Object.entries(entries)) {
        if (name in merged[kind]) throw new Error(`Two ${kind} handlers are registered as "${name}"`);
        merged[kind][name] = handler;
      }
    }
  }

  return merged as unknown as Registry;
};

const lookup = <A>(where: string, kind: string, table: Readonly<Record<string, A>>, name: string): A => {
  const found = table[name];
  if (found === undefined) {
    throw new Error(`${where} uses the ${kind} handler "${name}", which @bunny.net/domain doesn't register`);
  }
  return found;
};

const generated = <A>(where: string, what: string, table: Readonly<Record<string, A>>, key: string): A => {
  const found = table[key];
  if (found === undefined) throw new Error(`${where} has no generated ${what}. Run pnpm generate.`);
  return found;
};

/** A listing's rows: the answer itself, or its page's items (`Items`, or Magic Containers' `items`). */
const rows = (value: unknown): ReadonlyArray<Record<string, unknown>> => {
  if (Array.isArray(value)) return value;
  const page = value as { readonly Items?: unknown; readonly items?: unknown } | undefined;
  const items = page?.Items ?? page?.items;

  return Array.isArray(items) ? items : [];
};

/** A listing's rows as choices. `title` is a field name, or a `{Field}` template. */
const listing = (from: Ir.ChoicesFrom): Effect.Effect<ReadonlyArray<Choice>, DomainFailure, Ports> => {
  // Ask for a big page when the listing pages, so one request is usually all of it.
  const params = findCommand(from.from)?.params ?? [];
  const size = ["perPage", "limit"].find((name) => params.some((param) => param.name === name));
  const title = (row: Record<string, unknown>) =>
    from.title.includes("{")
      ? from.title.replace(/\{(\w+)\}/g, (_, field: string) => String(row[field] ?? ""))
      : String(row[from.title] ?? row[from.value]);

  return Effect.map(run(from.from, { params: size ? { [size]: 1000 } : {} }), (value) =>
    rows(value).map((row) => ({ title: title(row), value: row[from.value] as string | number })),
  );
};

/** Choices from a handler: the answers it uses, decoded with their defaults, then the handler. */
const fromHandler =
  (handler: (input: unknown) => Choices, schema: Schema.Top) =>
  (answers: Answers): Choices =>
    Schema.decodeUnknownEffect(schema as Schema.Decoder<unknown>)(answers).pipe(
      Effect.mapError((error) => new CommandInputError({ message: error.message.split("\n")[0] ?? "" })),
      Effect.flatMap((input) => {
        const choices = handler(input);
        return Effect.isEffect(choices) ? choices : Effect.succeed(choices);
      }),
    );

const choicesOf = (where: string, choices: Ir.Choices, handlers: Registry): Choices | ((input: Answers) => Choices) => {
  if ("fixed" in choices) return choices.fixed;
  if ("from" in choices) return listing(choices);
  const handler = lookup(where, "choices", handlers.choices, choices.handler);
  const schema = generated(where, `input for the choices handler "${choices.handler}"`, choiceInputs, choices.handler);
  return fromHandler(handler, schema);
};

const fieldOf = (where: string, field: Ir.ObjectField, schema: Schema.Top, handlers: Registry): Field => {
  const ask = field.ask;
  const when = ask?.when;

  return {
    key: field.key,
    flag: field.flag,
    description: field.description,
    type: field.type,
    schema,
    ...(field.values ? { values: field.values } : {}),
    ...(field.required !== undefined ? { required: field.required } : {}),
    ...(field.pattern ? { pattern: field.pattern } : {}),
    ...(field.local ? { local: field.local } : {}),
    ...(field.positional ? { positional: true } : {}),
    ...(field.short ? { short: field.short } : {}),
    ...(field.fromLink ? { fromLink: field.fromLink } : {}),
    ...(field.fields ? { fields: field.fields } : {}),
    ...(field.env ? { env: field.env } : {}),
    ...(field.secret ? { secret: true } : {}),
    ...(field.connection ? { connection: field.connection } : {}),
    ...(ask
      ? {
          ask: {
            message: ask.message,
            ...(when ? { when: (input: Answers) => when.every((clause) => holds(clause, input)) } : {}),
            ...(ask.choices ? { choices: choicesOf(`${where}.${field.key}`, ask.choices, handlers) } : {}),
            ...(ask.initial !== undefined ? { initial: ask.initial } : {}),
          },
        }
      : {}),
  };
};

/**
 * The action's input Schema: the generated one, which checks every rule
 * stated as data, then any named rule handlers (the generator puts them last).
 */
const inputOf = (where: string, action: Ir.ObjectAction, generatedInput: Schema.Top, handlers: Registry) => {
  const named = action.rules.flatMap((rule) =>
    "handler" in rule ? [lookup(where, "rules", handlers.rules, rule.handler)] : [],
  );
  return named.length === 0
    ? generatedInput
    : (generatedInput as Schema.Codec<object, unknown>).pipe(Schema.check(rules(...named)));
};

export const fromIr = (object: Ir.BusinessObject, handlers: Registry): BusinessObject => {
  const where = `Business object "${object.path.join(" ")}"`;
  const output = (name: string) => {
    const found = lookup(where, "outputs", handlers.outputs, name);
    return Schema.isSchema(found) ? found : found(object);
  };
  const source = object.id.choices && choicesOf(`${where} id`, object.id.choices, handlers);
  const choices = typeof source === "function" ? source({}) : source;
  const choose = Array.isArray(choices) ? Effect.succeed(choices) : choices;

  return {
    path: object.path,
    singular: object.singular,
    description: object.description,
    id: {
      name: object.id.name,
      schema: generated(where, "id Schema", objectIds, object.path.join(".")),
      type: generated(where, "id type", objectIdTypes, object.path.join(".")),
      ...(object.id.schema !== "PositiveId" && object.id.schema !== "TextId" ? { brand: object.id.schema } : {}),
    },
    ...(choose ? { choose: choose as Effect.Effect<ReadonlyArray<Choice>, DomainFailure, Ports> } : {}),
    ...(object.replaces ? { replaces: object.replaces } : {}),
    ...(object.section ? { section: object.section } : {}),
    ...(object.settings ? { settings: true as const } : {}),
    actions: object.actions.map((action): Action => {
      const at = `${where}, action ${action.name}`;
      const handler = lookup(at, "actions", handlers.actions, action.handler);
      const input = generated(at, "input Schema", actionInputs, [...object.path, action.name].join("."));
      const fields = (input as unknown as { readonly fields: Readonly<Record<string, Schema.Top>> }).fields;

      return {
        name: action.name,
        summary: action.summary,
        target: action.target,
        fields: action.fields.map((field) =>
          fieldOf(at, field, generated(at, `field ${field.key}`, fields, field.key), handlers),
        ),
        input: inputOf(at, action, input, handlers),
        readOnly: action.readOnly,
        ...(action.destructive !== undefined ? { destructive: action.destructive } : {}),
        ...(action.warning ? { warning: action.warning } : {}),
        ...(action.writes !== undefined ? { writes: action.writes } : {}),
        output: output(action.output),
        run: (id, input) => handler({ object, action }, id, input),
        ...(action.secrets ? { secrets: action.secrets } : {}),
        ...(action.unprinted ? { unprinted: action.unprinted } : {}),
        ...(action.env ? { env: action.env } : {}),
        ...(action.link ? { link: true } : {}),
        ...(action.linkIn ? { linkIn: action.linkIn } : {}),
        ...(action.unlink ? { unlink: true } : {}),
        ...(action.confirms ? { confirms: true } : {}),
        ...(action.offers ? { offers: action.offers } : {}),
        needs: action.needs ?? [],
        ...(action.session ? { session: action.session } : {}),
        ...(action.exitCode ? { exitCode: action.exitCode } : {}),
        ...(action.byAddress ? { byAddress: true } : {}),
        ...(action.streams ? { streams: true } : {}),
        ...(action.text ? { text: action.text } : {}),
        ...(action.textBy ? { textBy: action.textBy } : {}),
        ...(action.tables ? { tables: action.tables } : {}),
      };
    }),
  };
};

/**
 * What `bunny deploy` runs an object through: its `deploy` block, with the
 * code it names looked up, and the object's own actions and id Schema.
 */
export interface DeployObject {
  readonly object: BusinessObject;
  readonly declared: Ir.BusinessObject;
  readonly deploy: Ir.Deploy;
  /** Reads one by id: the object, encoded with `document`. */
  readonly read: (id: unknown) => Effect.Effect<unknown, DomainFailure, Ports>;
  readonly document: Schema.Top;
  readonly create: Action;
  readonly update?: Action;
  /** Outputs made on demand, by output name. */
  readonly generated: Readonly<Record<string, (id: unknown) => Effect.Effect<string, DomainFailure, Ports>>>;
  /** The action fields `create` and `update` take, by key: types, required, local. */
  readonly createFields: ReadonlyMap<string, Ir.ObjectField>;
  readonly updateFields: ReadonlyMap<string, Ir.ObjectField>;
}

/** The deploy form of an object whose IR declares `deploy`. */
export const deployOf = (declared: Ir.BusinessObject, object: BusinessObject, handlers: Registry): DeployObject => {
  const deploy = declared.deploy;
  const where = `Business object "${declared.path.join(" ")}", deploy`;
  if (!deploy) throw new Error(`${where}: the IR declares none`);
  const action = (name: string) => {
    const found = object.actions.find((each) => each.name === name);
    if (!found) throw new Error(`${where} names the action "${name}", which it doesn't have`);
    return found;
  };
  const fieldsOf = (name: string | undefined) =>
    new Map((declared.actions.find((each) => each.name === name)?.fields ?? []).map((field) => [field.key, field]));
  const document = lookup(where, "outputs", handlers.outputs, deploy.document);

  return {
    object,
    declared,
    deploy,
    read: lookup(where, "reads", handlers.reads, deploy.read),
    document: Schema.isSchema(document) ? document : document(declared),
    create: action(deploy.create),
    ...(deploy.update ? { update: action(deploy.update) } : {}),
    generated: Object.fromEntries(
      Object.entries(deploy.generated ?? {}).map(([output, name]) => [
        output,
        lookup(where, "generated", handlers.generated, name),
      ]),
    ),
    createFields: fieldsOf(deploy.create),
    updateFields: fieldsOf(deploy.update),
  };
};

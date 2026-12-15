import { Progress } from "@bunny.net/effect-kit";
import { Effect, Layer } from "effect";
import type { Spec, Specs } from "@/core/cli-spec/spec.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import {
  type ConfirmationNeedsForce,
  requireConfirmable,
} from "@/core/effect/confirm.ts";
import {
  Declined,
  effectCommands,
} from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt, type PromptUnanswered } from "@/core/effect/prompt.ts";
import { formatBytes, formatKeyValue, formatTable } from "@/core/format.ts";
import type { GlobalArgs } from "@/core/types.ts";
import sources from "@/generated/catalogue/sources.json";
import { type NativeLeaf, nativeLeaf } from "@/root/native.ts";
import { clientsLayer } from "./clients.ts";
import {
  buildInput,
  CatalogueInputError,
  call,
  describeRequest,
  type Invocation,
} from "./operation.ts";
import {
  cell,
  columnsOf,
  rowsOf,
  type ShapeOptions,
  shape,
  valueAt,
} from "./shape.ts";
import type { CommandMeta, FieldMeta, PickSource } from "./types.ts";

/** Every generated command runs on this: the edge, and the Core API client built on first use. */
const catalogue = effectCommands({
  layer: (args: GlobalArgs) =>
    Layer.provideMerge(clientsLayer, edgeLayer(args)),
  errors: {
    ...sharedErrors,
    CatalogueInputError: (failure: CatalogueInputError) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint: "Pass the value as a flag instead.",
    }),
  },
});

const PARAM = "param:";
const BODY = "body:";

const specOf = (
  field: FieldMeta,
  kind: "flag" | "positional",
): Spec<unknown> => ({
  kind,
  names: [field.flag],
  describe: [
    field.description ?? field.name,
    field.format === "date-time" ? "(ISO 8601)" : "",
    field.type === "array" ? "(comma separated)" : "",
  ]
    .filter(Boolean)
    .join(" "),
  type:
    field.type === "boolean"
      ? "boolean"
      : (field.type === "integer" || field.type === "number") &&
          !field.enumNames
        ? "number"
        : "string",
  ...(field.enumNames ? { choices: field.enumNames } : {}),
});

/** A command's flags and positionals: path parameters by position, every other input and the CLI's own switches as flags. */
export const specsFor = (meta: CommandMeta): Specs => {
  const positionals: Record<string, Spec<unknown>> = {};
  const flags: Record<string, Spec<unknown>> = {};
  const byPosition = new Set(meta.dx.positional ?? []);
  for (const param of meta.params) {
    if (param.in === "path") {
      positionals[PARAM + param.name] = specOf(param, "positional");
    }
  }
  for (const name of meta.dx.positional ?? []) {
    const param = meta.params.find((entry) => entry.name === name);
    const field = meta.body?.fields.find((entry) => entry.name === name);
    if (param) positionals[PARAM + name] = specOf(param, "positional");
    else if (field) positionals[BODY + name] = specOf(field, "positional");
  }
  for (const param of meta.params) {
    if (param.in !== "path" && !byPosition.has(param.name)) {
      flags[PARAM + param.name] = specOf(param, "flag");
    }
  }
  for (const field of meta.body?.fields ?? []) {
    if (!byPosition.has(field.name)) {
      flags[BODY + field.name] = specOf(field, "flag");
    }
  }
  const taken = new Set(Object.values(flags).map((spec) => spec.names[0]));
  const own = (name: string, spec: Omit<Spec<unknown>, "kind" | "names">) => {
    if (!taken.has(name))
      flags[name] = { kind: "flag", names: [name], ...spec };
  };
  if (meta.response.shape !== "none") {
    own("fields", {
      type: "string",
      describe: `Fields to show, comma separated${meta.view ? ` (default: ${meta.view.join(",")})` : ""}`,
    });
    own("full", {
      type: "boolean",
      describe:
        "Print the whole answer, secrets left out (name one with --fields)",
    });
  }
  if (meta.destructive || meta.dx.confirm) {
    flags.force = {
      kind: "flag",
      names: ["force", "f"],
      type: "boolean",
      describe: "Skip the confirmation",
    };
  }
  own("dry-run", {
    type: "boolean",
    describe: "Print the request instead of sending it",
  });
  return { positionals, flags };
};

/** `{name}` in a template filled from the input, by API name or flag. */
const fill = (template: string, invocation: Invocation, meta: CommandMeta) =>
  template.replace(/\{([\w-]+)\}/g, (_, key: string) => {
    const field = [...meta.params, ...(meta.body?.fields ?? [])].find(
      (entry) => entry.name === key || entry.flag === key,
    );
    const name = field?.name ?? key;
    return String(
      invocation.params[name] ?? invocation.body?.[name] ?? `{${key}}`,
    );
  });

type Prepared =
  | { readonly kind: "dry"; readonly input: Record<string, unknown> }
  | {
      readonly kind: "call";
      readonly input: Record<string, unknown>;
      readonly invocation: Invocation;
      readonly options: ShapeOptions;
    };

type Result =
  | { readonly kind: "dry"; readonly request: unknown }
  | {
      readonly kind: "done";
      readonly value: unknown;
      readonly invocation: Invocation;
      readonly options: ShapeOptions;
    };

type Args = Record<string, unknown> & GlobalArgs;

const listFor = (fields: string | undefined) =>
  fields
    ?.split(",")
    .map((field) => field.trim())
    .filter(Boolean);

/** Pick a missing path parameter from a list command's rows, named by `Name` and `Id`. */
const pickFrom = (source: PickSource, label: string) =>
  Effect.gen(function* () {
    const value = yield* call(source.id, {});
    const rows = (
      source.response.shape === "page"
        ? ((value as { Items?: unknown[] })?.Items ?? [])
        : Array.isArray(value)
          ? value
          : []
    ) as ReadonlyArray<Record<string, unknown>>;
    if (rows.length === 0) {
      return yield* new CatalogueInputError({
        message: `No ${label.toLowerCase()}s to pick from.`,
      });
    }
    const prompt = yield* Prompt;
    return yield* prompt.select({
      message: `${label}:`,
      choices: rows.map((row) => ({
        title: `${String(row.Name ?? row.Id)} (${String(row.Id)})`,
        value: row.Id,
      })),
    });
  });

/** Ask for a missing input: a choice for an enum, yes or no for a boolean, text otherwise. */
const askFor = (field: FieldMeta) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const message = `${field.description ?? field.name}:`;
    if (field.enumNames) {
      return yield* prompt.select({
        message,
        choices: field.enumNames.map((name) => ({ title: name, value: name })),
      });
    }
    if (field.type === "boolean") return yield* prompt.confirm({ message });
    const typed = yield* prompt.text({
      message,
      validate: (value) =>
        value.trim() === "" ? `${field.name} is required.` : true,
    });
    return field.type === "integer" || field.type === "number"
      ? Number(typed)
      : typed;
  });

const prepare = (meta: CommandMeta) => (args: Args) =>
  Effect.gen(function* () {
    const params: Record<string, unknown> = {};
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
      if (value === undefined) continue;
      if (key.startsWith(PARAM)) params[key.slice(PARAM.length)] = value;
      if (key.startsWith(BODY)) body[key.slice(BODY.length)] = value;
    }

    const interactivity = yield* Interactivity;
    const canAsk = yield* interactivity.canPrompt(args.output);
    if (canAsk && args["dry-run"] !== true) {
      for (const [param, pick] of Object.entries(meta.dx.pick ?? {})) {
        const source = (sources as unknown as ReadonlyArray<PickSource>).find(
          (entry) => entry.id === pick.from,
        );
        if (params[param] === undefined && source)
          params[param] = yield* pickFrom(source, pick.label);
      }
      const asked = new Set([
        ...(meta.dx.ask ?? []),
        ...meta.params.filter((p) => p.required).map((p) => p.name),
        ...(meta.body?.fields ?? [])
          .filter((f) => f.required)
          .map((f) => f.name),
      ]);
      for (const param of meta.params) {
        if (asked.has(param.name) && params[param.name] === undefined)
          params[param.name] = yield* askFor(param);
      }
      for (const field of meta.body?.fields ?? []) {
        if (asked.has(field.name) && body[field.name] === undefined)
          body[field.name] = yield* askFor(field);
      }
    }

    const invocation: Invocation = {
      params,
      body: meta.body ? body : undefined,
    };
    const input = yield* buildInput(meta, invocation);
    if (args["dry-run"] === true)
      return { kind: "dry", input } satisfies Prepared;

    if (meta.destructive || meta.dx.confirm) {
      const question = fill(
        meta.dx.confirm ?? `Run ${meta.path.join(" ")}?`,
        invocation,
        meta,
      );
      yield* requireConfirmable(
        { force: args.force === true, output: args.output },
        {
          message: `"bunny ${meta.path.join(" ")}" needs a confirmation.`,
          hint: "Re-run with --force to skip it.",
        },
      );
      if (args.force !== true) {
        const prompt = yield* Prompt;
        if (!(yield* prompt.gate({ message: question }))) return Declined;
      }
    }
    const fields = listFor(args.fields as string | undefined);
    return {
      kind: "call",
      input,
      invocation,
      options: { ...(fields ? { fields } : {}), full: args.full === true },
    } satisfies Prepared;
  });

const program = (meta: CommandMeta) => (prepared: Prepared) =>
  prepared.kind === "dry"
    ? Effect.succeed<Result>({
        kind: "dry",
        request: describeRequest(meta, prepared.input),
      })
    : Progress.step(meta.dx.spinner ?? `${meta.summary}`)(
        Effect.map(
          call(meta.id, prepared.input),
          (value): Result => ({
            kind: "done",
            value,
            invocation: prepared.invocation,
            options: prepared.options,
          }),
        ),
      );

const render = (meta: CommandMeta) => (result: Result, args: Args) =>
  Effect.gen(function* () {
    const output = yield* Output;
    if (result.kind === "dry") {
      return yield* output.log(JSON.stringify(result.request, null, 2));
    }
    if (meta.response.shape === "none") {
      return yield* output.success(
        meta.dx.success
          ? fill(meta.dx.success, result.invocation, meta)
          : "Done.",
      );
    }
    const shaped = shape(meta, result.value, result.options);
    if (result.options.full)
      return yield* output.log(JSON.stringify(shaped, null, 2));
    const rows = rowsOf(meta, shaped);
    const columns = columnsOf(meta, rows, result.options.fields);
    const heading = (column: string) => meta.dx.labels?.[column] ?? column;
    // Sizes read as bytes only in text: JSON keeps the number.
    const shown = (row: unknown, column: string) => {
      const value = valueAt(row, column);
      return args.output !== "json" &&
        meta.dx.bytes?.includes(column) &&
        typeof value === "number"
        ? formatBytes(value)
        : cell(value);
    };
    const by = meta.dx.sort;
    const sorted = by
      ? [...rows].sort((a, b) =>
          cell(valueAt(a, by)).localeCompare(cell(valueAt(b, by)), undefined, {
            numeric: true,
          }),
        )
      : rows;
    if (meta.response.shape === "item") {
      yield* output.log(
        formatKeyValue(
          columns.map((column) => ({
            key: heading(column),
            value: shown(rows[0], column),
          })),
          args.output,
        ),
      );
    } else if (rows.length === 0) {
      yield* output.log("Nothing to show.");
    } else {
      yield* output.log(
        formatTable(
          columns.map(heading),
          sorted.map((row) => columns.map((column) => shown(row, column))),
          args.output,
        ),
      );
      const page = shaped as { TotalItems?: number; HasMoreItems?: boolean };
      if (meta.response.shape === "page" && page.HasMoreItems) {
        yield* output.dim(
          `Showing ${rows.length} of ${page.TotalItems}. Use --page for more.`,
        );
      }
    }
    if (!meta.readOnly && meta.dx.success) {
      yield* output.success(fill(meta.dx.success, result.invocation, meta));
    }
  });

/** One catalogue entry as a native leaf: the root parses it, the catalogue family runs it. */
export const generatedLeaf = (meta: CommandMeta): NativeLeaf => {
  const specs = specsFor(meta);
  const leaf = meta.path.at(-1) ?? "";
  const positionals = Object.values(specs.positionals).map(
    (spec) => `[${spec.names[0]}]`,
  );
  const command = catalogue.native<Args>()({
    command: [leaf, ...positionals].join(" "),
    aliases: meta.dx.aliases,
    describe: meta.summary,
    examples: meta.dx.examples,
    prepare: prepare(meta),
    program: program(meta),
    render: render(meta),
    json: (result) =>
      result.kind === "dry"
        ? result.request
        : meta.response.shape === "none"
          ? { ok: true }
          : shape(meta, result.value, result.options),
    errors: {},
  });
  return nativeLeaf(
    {
      command: command.command,
      describe: command.describe,
      ...(meta.dx.aliases ? { aliases: meta.dx.aliases } : {}),
      ...(command.examples ? { examples: command.examples } : {}),
      positionals: specs.positionals,
      flags: specs.flags,
    },
    (values, globals) =>
      command.run({
        ...globals,
        ...(values as Record<string, unknown>),
      } as Args),
  );
};

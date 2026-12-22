/**
 * Everything the CLI prints, and how a run ends.
 *
 * | How it ends                                   | Printed                                        | Exit |
 * | --------------------------------------------- | ---------------------------------------------- | ---- |
 * | A result                                      | text in a terminal, JSON when piped or asked   | 0    |
 * | A declined confirmation                       | `Cancelled.`                                   | 0    |
 * | A failure (bad input, the API said no)        | the error: stderr as text, stdout as JSON      | 1    |
 * | Unexpected (no API, a bug)                    | the same                                       | 2    |
 * | Ctrl-C                                        | nothing more, once cleanup has run             | 130  |
 *
 * In JSON mode stdout always carries exactly one document, the result or
 * `{ error, hint, status, field, validationErrors }`, so pipes and agents
 * can parse it whatever happened. Progress and plans go to stderr, and only
 * when stderr is a terminal.
 */
import { type ErrorDocument, present } from "@bunny.net/catalogue";
import { Cause, Console, Context, Data, Effect, Option } from "effect";
import { OutputSetting, outputFlag, verboseFlag } from "./settings.ts";

/** Which ends are terminals. Tests set this; real runs ask the process. */
export const Terminals = Context.Reference<{ readonly stdout: boolean; readonly stderr: boolean }>(
  "bunny/cli/Terminals",
  { defaultValue: () => ({ stdout: process.stdout.isTTY === true, stderr: process.stderr.isTTY === true }) },
);

/** Where the exit code goes. Real runs set `process.exitCode`; tests record it. */
export const ExitCode = Context.Reference<{ readonly set: (code: number) => void }>("bunny/cli/ExitCode", {
  defaultValue: () => ({
    set: (code) => {
      process.exitCode = code;
    },
  }),
});

/** A confirmation was declined: nothing happened, and that's fine. Exit 0. */
export class Declined extends Data.TaggedError("Declined") {}

/** `json` or `text`: the flag when given, else text for a terminal and JSON for a pipe. */
export const outputMode = Effect.gen(function* () {
  const explicit = yield* outputFlag;
  if (Option.isSome(explicit)) return explicit.value;

  return (yield* Terminals).stdout ? "text" : "json";
});

/** A person is watching stderr, so progress is worth printing. */
export const human = Effect.map(Terminals, (terminals) => terminals.stderr);

/** A line for people, such as progress. Silent when nobody's watching. */
export const say = (message: string) =>
  Effect.flatMap(human, (watching) => (watching ? Console.error(message) : Effect.void));

const MAX_CELL = 48;

/**
 * Text from the API is printed as text, never as terminal instructions: a
 * resource named with escape codes can't recolour, move or hide output.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const printable = (text: string) => text.replace(CONTROL, "");

/** Text printed as it is, so a file gets every byte; only a terminal is spared its control characters. */
export const printVerbatim = (text: string) =>
  Effect.flatMap(Terminals, ({ stdout }) => Console.log(stdout ? printable(text) : text));

/** The effect with its output as text, whatever stdout is. */
export const asText = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, OutputSetting, Option.some("text" as const));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list of objects in a cell shows each one's first value: hostnames, not JSON. */
const cellText = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => (isRecord(item) ? cellText(Object.values(item)[0]) : cellText(item))).join(", ");
  }

  return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
};

const cell = (value: unknown) => {
  if (value === undefined || value === null) return "";
  const text = printable(cellText(value));

  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL - 1)}…` : text;
};

/** Rows as a table, each cell cut to `MAX_CELL`; `whole` leaves the last column's (a reason) as long as it is. */
const table = (rows: ReadonlyArray<Record<string, unknown>>, whole = false) => {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const last = whole ? columns.at(-1) : undefined;
  const cells = rows.map((row) =>
    columns.map((column) =>
      column === last ? printable(cellText(row[column] ?? "")).replace(/\s+/g, " ") : cell(row[column]),
    ),
  );
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...cells.map((row) => (row[index] as string).length)),
  );
  const line = (values: ReadonlyArray<string>) =>
    values
      .map((value, index) => value.padEnd(widths[index] as number))
      .join("  ")
      .trimEnd();

  return [line(columns), ...cells.map(line)].join("\n");
};

const pairs = (record: Record<string, unknown>) => {
  const width = Math.max(...Object.keys(record).map((key) => key.length));

  return Object.entries(record)
    .map(([key, value]) => {
      const shown = value === undefined || value === null ? "" : printable(cellText(value));

      return `${key.padEnd(width)}  ${shown}`;
    })
    .join("\n");
};

/** A shaped result as text: a table for lists, `key  value` lines for one object. */
export const renderText = (value: unknown): string => {
  if (Array.isArray(value)) {
    if (value.length === 0) return "No results.";

    return value.every(isRecord) ? table(value) : value.map((item) => cell(item)).join("\n");
  }
  // A page: `{ Items, TotalItems }`, or Stream's `{ items, totalItems }`.
  const page = isRecord(value) ? (["Items", "items"] as const).find((key) => Array.isArray(value[key])) : undefined;
  if (isRecord(value) && page) {
    const { [page]: list, ...rest } = value;
    const Items = list as ReadonlyArray<unknown>;
    const totalValue = rest.TotalItems ?? rest.totalItems;
    const total = typeof totalValue === "number" ? totalValue : undefined;
    const footer =
      total !== undefined && total > Items.length
        ? `\nShowing ${Items.length} of ${total}. Use --limit or --all for more.`
        : typeof rest.Note === "string"
          ? `\n${rest.Note}`
          : "";

    return `${renderText(Items)}${footer}`;
  }
  if (isRecord(value)) return Object.keys(value).length === 0 ? "Done." : pairs(value);

  return value === undefined ? "Done." : printable(String(value));
};

/** One object whose lists named in `tables` are counted among its fields, then shown a row each below. */
const renderTables = (value: unknown, tables: ReadonlyArray<string>) => {
  if (!isRecord(value)) return renderText(value);
  const lists = tables.flatMap((key) => {
    const rows = value[key];
    return Array.isArray(rows) && rows.every(isRecord) ? [{ key, rows }] : [];
  });
  const counts = Object.fromEntries(lists.map(({ key, rows }) => [key, rows.length]));
  return [
    renderText({ ...value, ...counts }),
    ...lists.flatMap(({ key, rows }) => (rows.length > 0 ? [`${key}:\n${table(rows, true)}`] : [])),
  ].join("\n\n");
};

/** Print a command's result in the run's output mode. `tables`: the lists in it text shows a row each. */
export const printResult = (value: unknown, tables: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const mode = yield* outputMode;
    if (mode === "text") return yield* Console.log(renderTables(value, tables));
    const { stdout } = yield* Terminals;

    return yield* Console.log(
      stdout ? JSON.stringify(value ?? { ok: true }, null, 2) : JSON.stringify(value ?? { ok: true }),
    );
  });

/** Kept for hand-written commands whose result is always a JSON document (`search`, `schema`). */
export const printJson = printResult;

interface Failure {
  readonly _tag: string;
  readonly message: string;
}

/** A failure's document, with what the CLI's own failures add (the step that failed, what already exists). */
const documentOf = (failure: Failure) => {
  const presented = present(failure);
  const extra = failure as { readonly resource?: unknown; readonly step?: unknown; readonly completed?: unknown };
  const where = typeof extra.step === "string" ? extra.step : typeof extra.resource === "string" ? extra.resource : "";
  const document: ErrorDocument & { readonly completed?: unknown } = {
    ...presented.document,
    // Some messages open with their step already: `Publishing failed: …`.
    error:
      where && !presented.document.error.startsWith(where)
        ? `${where}: ${presented.document.error}`
        : presented.document.error,
    ...(extra.completed !== undefined ? { completed: extra.completed } : {}),
  };

  return { ...presented, document };
};

const MAX_LISTED = 20;

/** What a failure left done, on one line, its long lists cut: JSON output has them whole. */
const brief = (value: unknown) =>
  JSON.stringify(value, (_, each: unknown) =>
    Array.isArray(each) && each.length > MAX_LISTED
      ? [...each.slice(0, MAX_LISTED), `and ${each.length - MAX_LISTED} more`]
      : each,
  );

/** What a failure left done, as text: lists of objects a row each, anything simpler on one line. */
const leftDone = (completed: unknown) => {
  const lists = isRecord(completed)
    ? Object.entries(completed).filter(
        (entry): entry is [string, Array<Record<string, unknown>>] =>
          Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every(isRecord),
      )
    : [];
  if (lists.length === 0) return [`  completed: ${brief(completed)}`];
  return lists.flatMap(([key, rows]) => [
    `\n${key} (${rows.length}):\n${table(rows.slice(0, MAX_LISTED), true)}`,
    ...(rows.length > MAX_LISTED ? [`and ${rows.length - MAX_LISTED} more: --output json lists them all`] : []),
  ]);
};

/** Print a failure and set the exit code: 1, or 2 when it's unexpected. */
export const printFailure = (failure: Failure) =>
  Effect.gen(function* () {
    const { document, unexpected, detail } = documentOf(failure);
    (yield* ExitCode).set(unexpected ? 2 : 1);
    if ((yield* outputMode) === "json") return yield* Console.log(JSON.stringify(document));
    const verbose = yield* verboseFlag;
    const { error, hint, status: _status, validationErrors, completed, ...rest } = document;
    // One line per field the API refused: `  name: Missing required field 'name'.`
    const refused = Object.entries((validationErrors ?? {}) as Record<string, ReadonlyArray<string>>).flatMap(
      ([field, messages]) => messages.map((message) => (field ? `  ${field}: ${message}` : `  ${message}`)),
    );
    yield* Console.error(
      printable(
        [
          `✗ ${error}`,
          ...refused,
          ...(hint ? [`  ${hint}`] : []),
          ...Object.entries(rest).map(
            ([key, value]) => `  ${key}: ${typeof value === "string" ? value : brief(value)}`,
          ),
          ...(verbose && detail ? [`  (${detail})`] : []),
          ...(completed !== undefined ? leftDone(completed) : []),
        ].join("\n"),
      ).replace(/\r/g, ""),
    );
  });

const unexpectedMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);

  return error instanceof Error ? error.message : String(error);
};

/**
 * How every command ends. Failures are printed once, here, with their exit
 * code; a declined confirmation prints `Cancelled.`; anything unexpected
 * (a defect) exits 2. Interrupts pass through, so Ctrl-C exits 130.
 */
export const handled = <A, R>(effect: Effect.Effect<A, Failure, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catch((failure: Failure) =>
      // `QuitError`: Ctrl+C at a question.
      failure._tag === "Declined" || failure._tag === "QuitError" ? Console.error("Cancelled.") : printFailure(failure),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.gen(function* () {
            yield* printFailure({ _tag: "Unexpected", message: `Unexpected error: ${unexpectedMessage(cause)}` });
            (yield* ExitCode).set(2);
          }),
    ),
  );

/**
 * From what the database answered to what the shell shows: the
 * anti-corruption layer. Its quirks are named here, once:
 *
 * - Rows come back in column order, values in SQLite's types: an integer
 *   past 2^53 is a `bigint` (shown as text, since JSON numbers would round
 *   it), a blob is bytes (shown as SQL's own `X'0A0B'`).
 * - Two columns of one name (a join) both come back: a row object holds the
 *   second as `id_2`, and text shows both under the name they have.
 * - A tracking row's `applied_at` is the database's text (`2026-12-16 10:00:00`).
 */
import { columnMask, masked, type SqlMode, type SqlRows } from "./model.ts";

type Value = null | string | number | bigint | Uint8Array;

interface Answer {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<Value>>;
  readonly rowsAffected: number;
}

/** A value JSON can carry without losing it. */
export const shown = (value: Value): string | number | null => {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (value instanceof Uint8Array) {
    return `X'${[...value].map((byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join("")}'`;
  }
  return value;
};

/** A key per column: the second `id` is `id_2`, whatever else is called that. */
const keysOf = (columns: ReadonlyArray<string>) => {
  const used = new Set(columns);
  const seen = new Set<string>();
  return columns.map((column) => {
    let key = column;
    for (let n = 2; seen.has(key) || (key !== column && used.has(key)); n++) key = `${column}_${n}`;
    seen.add(key);
    return key;
  });
};

/** One result's values in column order, each column masked unless `unmask`. */
const cellsOf = (answer: Pick<Answer, "columns" | "rows">, unmask: boolean) => {
  const masks = answer.columns.map((column) => (unmask ? "none" : columnMask(column)));
  return answer.rows.map((row) =>
    answer.columns.map((_, index) => masked(masks[index] ?? "none", shown(row[index] ?? null))),
  );
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const changed = (answer: Answer) => `${count(answer.rowsAffected, "row")} changed.`;

const noteOf = (answer: Answer, unmask: boolean) => {
  if (answer.columns.length === 0) return changed(answer);
  const hidden = unmask || answer.rows.length === 0 ? [] : answer.columns.filter((each) => columnMask(each) !== "none");
  return [
    `${count(answer.rows.length, "row")}.`,
    ...(hidden.length > 0 ? [`${hidden.join(", ")} masked (--unmask to show).`] : []),
  ].join(" ");
};

// Results as text -----------------------------------------------------------

type Row = ReadonlyArray<string>;

const linesOf = (cell: string) => cell.split("\n");

/** As a terminal shows it: escape codes and control characters gone, so they don't count in a column's width. */
const visible = (text: string) =>
  text
    .replace(/\t/g, "    ")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");

const graphemes = new Intl.Segmenter();
const WIDE =
  /^(?:\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}])|\ufe0f/u;

/** How many terminal columns text takes: two for a wide character or an emoji. */
const widthOf = (text: string) =>
  /^[\x20-\x7e]*$/.test(text)
    ? text.length
    : [...graphemes.segment(text)].reduce((sum, { segment }) => sum + (WIDE.test(segment) ? 2 : 1), 0);

const padded = (text: string, width: number) => text + " ".repeat(Math.max(0, width - widthOf(text)));

/** How wide each column is. */
const widthsOf = (rows: ReadonlyArray<Row>) =>
  (rows[0] ?? []).map((_, index) =>
    rows.reduce((widest, row) => Math.max(widest, ...linesOf(row[index] ?? "").map(widthOf)), 0),
  );

/** A row as the lines it takes, padded into columns: several when a value has several. */
const aligned = (row: Row, widths: ReadonlyArray<number>, gap: string) => {
  const cells = row.map(linesOf);
  return Array.from({ length: Math.max(1, ...cells.map((lines) => lines.length)) }, (_, line) =>
    cells.map((lines, index) => padded(lines[line] ?? "", widths[index] ?? 0)).join(gap),
  );
};

const plain = (rows: ReadonlyArray<Row>) => {
  const widths = widthsOf(rows);
  return rows.flatMap((row) => aligned(row, widths, "  ").map((line) => line.trimEnd())).join("\n");
};

const boxed = (header: Row, rows: ReadonlyArray<Row>) => {
  const widths = widthsOf([header, ...rows]);
  const rule = (left: string, middle: string, right: string) =>
    `${left}${widths.map((width) => "─".repeat(width + 2)).join(middle)}${right}`;
  const lines = (row: Row) => aligned(row, widths, " │ ").map((line) => `│ ${line} │`);
  return [rule("┌", "┬", "┐"), ...lines(header), rule("├", "┼", "┤"), ...rows.flatMap(lines), rule("└", "┴", "┘")].join(
    "\n",
  );
};

const csvCell = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const markdownRow = (cells: Row) =>
  `| ${cells.map((cell) => cell.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>")).join(" | ")} |`;

/** One result as text. A row's missing value is `NULL`, except in JSON, which has its own. */
const resultText = (answer: Answer, mode: SqlMode, unmask: boolean) => {
  const cells = cellsOf(answer, unmask);
  if (mode === "json") return JSON.stringify(recordsOf(answer.columns, cells), null, 2);
  if (answer.columns.length === 0) return mode === "csv" && answer.rowsAffected === 0 ? "" : changed(answer);
  const rows = cells.map((row) => row.map((value) => (value === null ? "NULL" : String(value))));
  switch (mode) {
    case "csv":
      return [answer.columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    case "markdown":
      return [markdownRow(answer.columns), markdownRow(answer.columns.map(() => "---")), ...rows.map(markdownRow)].join(
        "\n",
      );
    case "table":
      return `${boxed(
        answer.columns,
        rows.map((row) => row.map(visible)),
      )}\n${noteOf(answer, unmask)}`;
    default:
      return `${plain([answer.columns, ...rows.map((row) => row.map(visible))])}\n${noteOf(answer, unmask)}`;
  }
};

const recordsOf = (columns: ReadonlyArray<string>, cells: ReadonlyArray<ReadonlyArray<unknown>>) => {
  const keys = keysOf(columns);
  return cells.map((row) => Object.fromEntries(row.map((value, index) => [keys[index], value])));
};

/** What the shell shows for statements run: each with its own rows and note, and all of them as text. */
export const sqlRowsFrom = (
  database: string,
  statements: ReadonlyArray<string>,
  answers: ReadonlyArray<Answer>,
  show: { readonly unmask: boolean; readonly mode?: SqlMode | undefined },
): typeof SqlRows.Encoded => ({
  database,
  statements: answers.map((answer, index) => ({
    sql: statements[index] ?? "",
    columns: [...answer.columns],
    rowsAffected: answer.rowsAffected,
    items: recordsOf(answer.columns, cellsOf(answer, show.unmask)),
    note: noteOf(answer, show.unmask),
  })),
  text: answers
    .map((answer) => resultText(answer, show.mode ?? "default", show.unmask))
    .filter((text) => text !== "")
    .join(show.mode === "json" ? "\n" : "\n\n"),
});

/** The tracking table's rows: name, checksum, when. */
export const appliedFrom = (answer: Pick<Answer, "columns" | "rows">) => {
  const at = (name: string) => answer.columns.indexOf(name);
  return answer.rows.map((row) => ({
    name: String(row[at("name")]),
    checksum: String(row[at("checksum")]),
    appliedAt: String(row[at("applied_at")]),
  }));
};

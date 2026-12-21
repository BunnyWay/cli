/**
 * From what the database answered to what the shell shows: the
 * anti-corruption layer. Its quirks are named here, once:
 *
 * - Rows come back in column order, values in SQLite's types: an integer
 *   past 2^53 is a `bigint` (shown as text, since JSON numbers would round
 *   it), a blob is bytes (shown as SQL's own `X'0A0B'`).
 * - Two columns of one name (a join) keep the first value, as a row object
 *   can only hold one.
 * - A tracking row's `applied_at` is the database's text (`2026-12-16 10:00:00`).
 */
import { columnMask, masked, type SqlRows } from "./model.ts";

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

/** One result's rows as objects, each column masked unless `unmask`. */
export const rowsOf = (answer: Pick<Answer, "columns" | "rows">, unmask: boolean) => {
  const masks = answer.columns.map((column) => (unmask ? "none" : columnMask(column)));
  return answer.rows.map((row) => {
    const record: Record<string, unknown> = {};
    answer.columns.forEach((column, index) => {
      if (column in record) return;
      record[column] = masked(masks[index] ?? "none", shown(row[index] ?? null));
    });
    return record;
  });
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the shell shows for statements run: the last result with columns as rows, and a note. */
export const sqlRowsFrom = (
  database: string,
  statements: ReadonlyArray<string>,
  answers: ReadonlyArray<Answer>,
  unmask: boolean,
): typeof SqlRows.Encoded => {
  const last = [...answers].reverse().find((answer) => answer.columns.length > 0);
  const changed = answers
    .filter((answer) => answer.columns.length === 0)
    .reduce((sum, answer) => sum + answer.rowsAffected, 0);
  const hidden = last && !unmask ? last.columns.filter((column) => columnMask(column) !== "none") : [];
  const note = [
    ...(last ? [count(last.rows.length, "row")] : []),
    ...(changed > 0 || !last ? [`${count(changed, "row")} changed`] : []),
    ...(hidden.length > 0 && (last?.rows.length ?? 0) > 0 ? [`${hidden.join(", ")} masked (--unmask to show)`] : []),
  ].join(". ");
  return {
    database,
    statements: statements.map((sql, index) => ({
      sql,
      columns: [...(answers[index]?.columns ?? [])],
      rowsAffected: answers[index]?.rowsAffected ?? 0,
    })),
    items: last ? rowsOf(last, unmask) : [],
    Note: `${note}.`,
  };
};

/** The tracking table's rows: name, checksum, when. */
export const appliedFrom = (answer: Pick<Answer, "columns" | "rows">) => {
  const at = (name: string) => answer.columns.indexOf(name);
  return answer.rows.map((row) => ({
    name: String(row[at("name")]),
    checksum: String(row[at("checksum")]),
    appliedAt: String(row[at("applied_at")]),
  }));
};

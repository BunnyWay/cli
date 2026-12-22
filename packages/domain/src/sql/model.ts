/**
 * A database's rows, as the shell shows them, and its migrations, as files
 * here and rows in its `__bunny_migrations` table. Pure: what a statement
 * is, which columns look sensitive, what state a migration is in.
 *
 * | Business object | Resources                                                          |
 * | --------------- | ------------------------------------------------------------------ |
 * | SqlOutput       | The statements' results (`Sql` port), each one's rows masked       |
 * | MigrationList   | `*.sql` files in the migrations directory, and the tracking table  |
 * | MigrationRun    | The pending files, each applied with its tracking row in one batch |
 *
 * The tracking table, its columns, the migration names (paths relative to
 * the directory, with `/`) and the checksum (SHA-256 of the file, line
 * endings and surrounding whitespace aside) are the released CLI's, so a
 * project can move between the two.
 */
import { Schema } from "effect";
import type { DbShellInput } from "../generated/inputs.ts";

/** The table recording applied migrations. The `__` prefix keeps it out of studio and REST introspection. */
export const MIGRATIONS_TABLE = "__bunny_migrations";

/** Where migrations are when nothing says. */
export const DEFAULT_MIGRATIONS_DIR = "migrations";

/** Checked when the default isn't there: what `drizzle-kit generate` writes. Never for a new file. */
export const FALLBACK_MIGRATIONS_DIRS: ReadonlyArray<string> = ["drizzle"];

// Statements ----------------------------------------------------------------

/** Statements whose body is a `BEGIN ... END` block, so inner semicolons don't end them. */
const BLOCK_BODY_START = /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i;

const where = (sql: string, offset: number) => {
  const before = sql.slice(0, offset);
  return `line ${(before.match(/\n/g)?.length ?? 0) + 1}, column ${offset - before.lastIndexOf("\n")}`;
};

/** Quoted strings and identifiers blanked out, so a keyword inside one doesn't count. */
const unquoted = (sql: string) => {
  let out = "";
  let quote: string | undefined;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] as string;
    if (quote) {
      if (ch !== quote) continue;
      if (quote !== "]" && sql[i + 1] === quote) {
        i++;
        continue;
      }
      quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      quote = ch === "[" ? "]" : ch;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
};

/** Inside a trigger's `BEGIN ... END` that isn't closed yet (`CASE ... END` counts as a pair too). */
const inBlockBody = (current: string) => {
  const trimmed = current.trim();
  if (!BLOCK_BODY_START.test(trimmed)) return false;
  const bare = unquoted(trimmed);
  return (bare.match(/\bEND\b/gi) ?? []).length < (bare.match(/\b(?:BEGIN|CASE)\b/gi) ?? []).length;
};

/**
 * SQL split into statements: SQLite's quoting (`'`, `"`, `` ` ``, `[]`,
 * doubled to escape), `--` and block comments dropped, a trigger's body
 * kept whole. An unterminated quote or comment is a problem rather than a
 * silently shortened migration. `ended`: nothing follows the last `;`.
 */
export const splitStatements = (
  sql: string,
): { readonly statements: ReadonlyArray<string>; readonly ended: boolean } | { readonly problem: string } => {
  const statements: Array<string> = [];
  let current = "";
  let quote: string | undefined;
  let quoteStart = -1;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] as string;
    if (quote) {
      current += ch;
      if (ch !== quote) continue;
      if (quote !== "]" && sql[i + 1] === quote) {
        current += quote;
        i++;
        continue;
      }
      quote = undefined;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      if (end === -1) break;
      i = end;
      current += "\n";
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2);
      if (close === -1) return { problem: `Unterminated block comment at ${where(sql, i)}` };
      i = close + 1;
      current += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      quote = ch === "[" ? "]" : ch;
      quoteStart = i;
      current += ch;
      continue;
    }
    if (ch === ";" && !inBlockBody(current)) {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote) return { problem: `Unterminated quoted value at ${where(sql, quoteStart)}` };
  const ended = current.trim() === "";
  if (!ended) statements.push(current.trim());
  return { statements, ended };
};

/** Whether typed SQL is finished: its last `;` ends a statement, rather than being in quotes, a comment or a trigger's body. */
export const isFinished = (sql: string) => {
  const split = splitStatements(sql);
  return "statements" in split && split.ended && (split.statements.length > 0 || /^[\s;]+$/.test(sql));
};

/** Statements that open or close a transaction, which a database reached one request at a time can't keep open. */
export const controlsTransaction = (statement: string) =>
  /^(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(statement);

/** A name in SQL, quoted: `"my table"`. */
export const quoteName = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** A text value in SQL: `'it''s'`. */
export const quoteText = (text: string) => `'${text.replace(/'/g, "''")}'`;

// Masking -------------------------------------------------------------------

/** Columns whose values are hidden unless `--unmask`: by what their names contain. */
export const SENSITIVE_SUBSTRINGS: ReadonlyArray<string> = [
  "password",
  "passwd",
  "secret",
  "_hash",
  "_token",
  "auth_token",
  "api_key",
  "apikey",
  "access_key",
  "private_key",
  "credit_card",
  "creditcard",
  "ssn",
];
export const SENSITIVE_PREFIXES: ReadonlyArray<string> = ["encrypted_", "hashed_"];
/** Columns whose emails keep their first and last letters and domain. */
export const EMAIL_SUBSTRINGS: ReadonlyArray<string> = ["email", "e_mail"];

const MASK = "********";

/** How a column's values are shown: whole, hidden, or as a masked email. The released CLI's rules. */
export const columnMask = (name: string): "none" | "full" | "email" => {
  const lower = name.toLowerCase();
  if (SENSITIVE_PREFIXES.some((prefix) => lower.startsWith(prefix))) return "full";
  if (SENSITIVE_SUBSTRINGS.some((part) => lower.includes(part))) return "full";
  if (EMAIL_SUBSTRINGS.some((part) => lower.includes(part))) return "email";
  return "none";
};

/** `j••••e@example.com`. */
export const maskEmail = (value: string) => {
  const at = value.indexOf("@");
  if (at < 1) return MASK;
  const local = value.slice(0, at);
  const domain = value.slice(at);
  return local.length === 1 ? `${local}••••${domain}` : `${local[0]}••••${local[local.length - 1]}${domain}`;
};

/** A value as shown, `null` staying null so a missing value isn't mistaken for a masked one. */
export const masked = (mask: "none" | "full" | "email", value: unknown) =>
  value === null || mask === "none" ? value : mask === "full" ? MASK : maskEmail(String(value));

// Migrations ----------------------------------------------------------------

export interface MigrationFile {
  /** Its path in the migrations directory, with `/`: `0001_add_users.sql`. Its identity. */
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface AppliedMigration {
  readonly name: string;
  readonly checksum: string;
  readonly appliedAt: string;
}

export const MigrationState = Schema.Literals(["applied", "pending", "modified", "missing", "out_of_order"]);
export type MigrationState = typeof MigrationState.Type;

/** What the checksum is of: the file with `\r\n` as `\n` and the ends trimmed, so an editor's line endings don't count. */
export const checksumText = (sql: string) => sql.replace(/\r\n/g, "\n").trim();

/** `Add users table!` → `add_users_table`, or nothing when it has no letter or number. */
export const slugify = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** One above the highest numeric prefix, four digits: `0003`. */
export const nextSequence = (names: ReadonlyArray<string>) => {
  const highest = Math.max(0, ...names.map((name) => Number.parseInt(/^(\d+)/.exec(name)?.[1] ?? "0", 10)));
  return String(highest + 1).padStart(4, "0");
};

/**
 * A glob relative to the migrations directory: `*.sql`, `*\/migration.sql`.
 * `*` and `?` within a segment; no `**`, no `..`, nothing absolute.
 */
export const patternProblem = (pattern: string) => {
  const portable = pattern.replace(/\\/g, "/");
  if (
    pattern.trim() === "" ||
    pattern.startsWith("!") ||
    portable.startsWith("/") ||
    /^[A-Za-z]:\//.test(portable) ||
    portable.split("/").some((segment) => segment === ".." || segment === "**" || segment === "")
  ) {
    return `${pattern} isn't a glob inside the migrations directory, such as *.sql or */migration.sql`;
  }
  return undefined;
};

/** One segment of a glob as a whole-name match. */
export const segmentMatcher = (segment: string) =>
  new RegExp(
    `^${segment
      .split("")
      .map((ch) => (ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
  );

/**
 * The files here joined with what the database recorded. A file whose
 * checksum changed is `modified`; a recorded one with no file, `missing`; a
 * new one sorting before the newest applied, `out_of_order`. Each means the
 * files no longer describe the database.
 */
export const migrationStatuses = (
  files: ReadonlyArray<Pick<MigrationFile, "name" | "checksum">>,
  applied: ReadonlyArray<AppliedMigration>,
) => {
  const byName = new Map(applied.map((row) => [row.name, row]));
  const newest =
    applied
      .map((row) => row.name)
      .sort()
      .at(-1) ?? "";
  const onDisk = new Set(files.map((file) => file.name));
  return [
    ...files.map((file) => {
      const row = byName.get(file.name);
      if (!row) {
        return {
          name: file.name,
          state: (newest && file.name < newest ? "out_of_order" : "pending") as MigrationState,
        };
      }
      return {
        name: file.name,
        state: (row.checksum === file.checksum ? "applied" : "modified") as MigrationState,
        appliedAt: row.appliedAt,
      };
    }),
    ...applied
      .filter((row) => !onDisk.has(row.name))
      .map((row) => ({ name: row.name, state: "missing" as MigrationState, appliedAt: row.appliedAt })),
  ];
};

/** States that make applying more ambiguous: `apply` stops unless `--allow-drift`. */
export const DRIFT: ReadonlySet<MigrationState> = new Set(["modified", "missing", "out_of_order"]);

/** What drift there is, in a sentence per kind, for a note or a refusal. */
export const driftSummary = (statuses: ReadonlyArray<{ readonly name: string; readonly state: MigrationState }>) => {
  const named = (state: MigrationState) => statuses.filter((status) => status.state === state).map((s) => s.name);
  const modified = named("modified");
  const missing = named("missing");
  const outOfOrder = named("out_of_order");
  return [
    ...(modified.length > 0 ? [`Changed since applied (add a new migration instead): ${modified.join(", ")}.`] : []),
    ...(missing.length > 0 ? [`Applied, but no longer here: ${missing.join(", ")}.`] : []),
    ...(outOfOrder.length > 0 ? [`Pending, but sorting before an applied one: ${outOfOrder.join(", ")}.`] : []),
  ];
};

/** How results are laid out as text: `--mode`, `.mode`. */
export type SqlMode = NonNullable<DbShellInput["mode"]>;

// Documents -----------------------------------------------------------------

/**
 * What the shell shows for a run: every statement with its own result, and
 * all of it as `text` in the mode asked for, which a terminal prints. A
 * dot-command that prints SQL (`.schema`, `.dump`) is that text.
 */
export const SqlRows = Schema.Struct({
  database: Schema.String,
  statements: Schema.Array(
    Schema.Struct({
      sql: Schema.String,
      /** As the statement names them, so a join's two `id` columns are both here. */
      columns: Schema.Array(Schema.String),
      rowsAffected: Schema.Number,
      /** Its rows, masked unless `--unmask`. The second column of a name is `id_2`. */
      items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      /** `2 rows.`, `1 row changed.`, and which columns are masked. */
      note: Schema.String,
    }),
  ),
  /** The results rendered as `--mode` says. Left out of the JSON document. */
  text: Schema.String,
});
export type SqlRows = typeof SqlRows.Type;

export const SqlOutput = Schema.Union([SqlRows, Schema.String]);
export type SqlOutput = typeof SqlOutput.Type;

export const MigrationFileDocument = Schema.Struct({
  name: Schema.NonEmptyString,
  /** Where it was written, relative to here. */
  path: Schema.NonEmptyString,
});
export type MigrationFileDocument = typeof MigrationFileDocument.Type;

export const MigrationList = Schema.Struct({
  database: Schema.String,
  dir: Schema.String,
  pattern: Schema.String,
  table: Schema.String,
  items: Schema.Array(
    Schema.Struct({ name: Schema.String, state: MigrationState, appliedAt: Schema.optionalKey(Schema.String) }),
  ),
  /** How many are pending, and any drift. */
  Note: Schema.optionalKey(Schema.String),
});
export type MigrationList = typeof MigrationList.Type;

export const MigrationRun = Schema.Struct({
  database: Schema.String,
  dir: Schema.String,
  pattern: Schema.String,
  table: Schema.String,
  /** Pending when it started, in the order they run. */
  planned: Schema.Array(Schema.String),
  applied: Schema.Array(Schema.String),
  /** Drift it went ahead despite (`--allow-drift`). */
  issues: Schema.Array(Schema.Struct({ name: Schema.String, state: MigrationState })),
});
export type MigrationRun = typeof MigrationRun.Type;

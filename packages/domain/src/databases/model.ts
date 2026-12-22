/**
 * A Bunny Database as a person means it: its address, and where it runs
 * and keeps its data.
 *
 * | Business object | Resources                                         |
 * | --------------- | ------------------------------------------------- |
 * | Database        | Database (`db.get`)                               |
 * | regions         | where its primaries and read replicas run         |
 * | storageRegion   | where its data is kept at rest (`db.regions`)     |
 */
import { Schema } from "effect";
import { DatabaseId } from "../kernel/ids.ts";

export const Database = Schema.Struct({
  id: DatabaseId,
  name: Schema.NonEmptyString,
  /** What a client connects to: `libsql://…`. */
  url: Schema.String,
  regions: Schema.Struct({
    primary: Schema.Array(Schema.NonEmptyString),
    replicas: Schema.Array(Schema.NonEmptyString),
  }),
  storageRegion: Schema.String,
}).check(
  Schema.makeFilter((database) =>
    database.regions.primary.length > 0 ? undefined : "a database has at least one primary region",
  ),
);
export type Database = typeof Database.Type;

/** `db quickstart`'s data from the overlay (`args`): each language's install line and snippet, and the variables. */
export const QuickstartArgs = Schema.Struct({
  snippets: Schema.Record(
    Schema.String,
    Schema.Struct({ title: Schema.String, install: Schema.String, code: Schema.String }),
  ),
  env: Schema.Struct({ url: Schema.String, token: Schema.String }),
});
export type QuickstartArgs = typeof QuickstartArgs.Type;

/** What `db quickstart` shows: the steps, and what goes in .env. */
export const Quickstart = Schema.Struct({
  database: Schema.Struct({ id: DatabaseId, name: Schema.String }),
  url: Schema.String,
  language: Schema.String,
  install: Schema.String,
  code: Schema.String,
  /** The variables the snippet reads. */
  variables: Schema.Struct({ url: Schema.String, token: Schema.String }),
  /** `minted`: a new full-access token, for .env only. `kept`: .env has one for this database. `none`: not asked for. */
  tokenFrom: Schema.Literals(["minted", "kept", "none"]),
  /** The new token: never printed, only offered to .env, and withheld from agents. */
  token: Schema.optionalKey(Schema.String),
  note: Schema.String,
});
export type Quickstart = typeof Quickstart.Type;

/** Whether a project's .env already connects to this database: its URL there, and a token beside it. */
export const envConnects = (
  entries: ReadonlyArray<{ readonly key: string; readonly value: string }>,
  variables: QuickstartArgs["env"],
  url: string,
) => {
  const value = (key: string) => entries.findLast((entry) => entry.key === key)?.value;
  return value(variables.url) === url && (value(variables.token) ?? "") !== "";
};

/** `db studio`'s run: which database, and the page's address on this machine. */
export const StudioRun = Schema.Struct({ database: DatabaseId, url: Schema.String });
export type StudioRun = typeof StudioRun.Type;

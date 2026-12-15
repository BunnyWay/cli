/** What one overlay file says about one API: read by `scripts/generate-catalogue.ts` only, never at runtime. */

/** How a generated command behaves for a person at a terminal. */
export interface Dx {
  /** The one-line description in help; the spec's summary is used when left out. */
  readonly describe?: string;
  /** Query or body inputs taken by position after the path parameters, in order. */
  readonly positional?: ReadonlyArray<string>;
  /** Columns of a table, or rows of a key-value block, in order. Dotted paths reach into arrays. */
  readonly columns?: ReadonlyArray<string>;
  /** Other spellings of the leaf. */
  readonly aliases?: ReadonlyArray<string>;
  /** Asked for when missing and a person can answer; otherwise the flag is required. */
  readonly ask?: ReadonlyArray<string>;
  /** A missing path parameter picked from the rows of a list command: `{ pullZoneId: "pullzones.list" }`. */
  readonly pick?: Readonly<
    Record<string, { readonly from: string; readonly label: string }>
  >;
  /** The confirmation before a write; `{name}` is filled from the input. Destructive commands always confirm. */
  readonly confirm?: string;
  /** Printed after a write succeeds; `{name}` is filled from the input. */
  readonly success?: string;
  /** Shown while the request runs. */
  readonly spinner?: string;
  /** Column headings for people, by field: `{ StorageUsed: "Used" }`. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Rows sorted by this field, ascending. */
  readonly sort?: string;
  /** Fields shown as a byte size (`1.2 GB`) in tables. */
  readonly bytes?: ReadonlyArray<string>;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
}

export type ApiName = "core" | "compute" | "magic-containers" | "database";

/** One file's naming and DX for one API's operations; the generator checks every name against the spec. */
export interface Overlay {
  readonly api: ApiName;
  /** OpenAPI tag to the family its operations are generated into whole, unnamed ones with names derived from their summaries. */
  readonly groups?: Readonly<
    Record<string, { readonly name: string; readonly description: string }>
  >;
  /** operationId to the command path below `bunny`; also callable by that path, dotted, as an id. */
  readonly commands?: Readonly<Record<string, string>>;
  /** operationId to an id that hand-written commands call, with no command of its own: `pullzones.hostnames.add`. */
  readonly calls?: Readonly<Record<string, string>>;
  /** Operations of a generated group left without a command. */
  readonly hidden?: ReadonlyArray<string>;
  /** Default fields per response model: the table columns and the JSON fields. */
  readonly views?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** The human side of each command, by command path. */
  readonly dx?: Readonly<Record<string, Dx>>;
  /** List operations pickers read, by the name `dx.pick` uses. */
  readonly pickSources?: Readonly<Record<string, string>>;
}

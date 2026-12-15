/** The shape of the generated catalogue: plain data, everything the CLI needs to run a command without importing a client. */

export type FieldType = "string" | "integer" | "number" | "boolean" | "array";

export interface FieldMeta {
  /** As the API and the client's input name it: `perPage`, `Name`. */
  readonly name: string;
  /** As a person types it: `per-page`, `name`. */
  readonly flag: string;
  readonly type: FieldType;
  readonly required: boolean;
  readonly description?: string;
  readonly format?: string;
  /** For an integer enum, its values; `enumNames` holds the names a person types. */
  readonly enum?: ReadonlyArray<string | number>;
  readonly enumNames?: ReadonlyArray<string>;
}

export interface ParamMeta extends FieldMeta {
  readonly in: "path" | "query";
}

export interface BodyMeta {
  readonly required: boolean;
  /** Top-level scalar properties, each a flag. */
  readonly fields: ReadonlyArray<FieldMeta>;
}

export interface EnumMeta {
  readonly values: ReadonlyArray<number>;
  readonly names: ReadonlyArray<string>;
}

export interface ResponseMeta {
  /** `item`: an object. `list`: an array. `page`: `{ Items, CurrentPage, TotalItems, HasMoreItems }`. `none`: no body. */
  readonly shape: "item" | "list" | "page" | "none";
  readonly model?: string;
  /** Integer enums in the model by dotted path, shown by name. */
  readonly enums?: Readonly<Record<string, EnumMeta>>;
}

/** The human side of a command, copied from the overlay. */
export interface DxMeta {
  readonly describe?: string;
  readonly positional?: ReadonlyArray<string>;
  readonly columns?: ReadonlyArray<string>;
  readonly aliases?: ReadonlyArray<string>;
  readonly ask?: ReadonlyArray<string>;
  readonly pick?: Readonly<
    Record<string, { readonly from: string; readonly label: string }>
  >;
  readonly confirm?: string;
  readonly success?: string;
  readonly spinner?: string;
  /** Column headings for people, by field: `{ StorageUsed: "Used" }`. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Rows sorted by this field, ascending. */
  readonly sort?: string;
  /** Fields shown as a byte size (`1.2 GB`) in tables. */
  readonly bytes?: ReadonlyArray<string>;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
}

export interface CommandMeta {
  /** Dotted command path, also the key of its operation: `billing.summary`. */
  readonly id: string;
  /** Below `bunny`: `["dns", "zone", "check-availability"]`. */
  readonly path: ReadonlyArray<string>;
  readonly operationId: string;
  /** The API it calls: `core`, `compute`, `magic-containers`, `database`. */
  readonly api: "core" | "compute" | "magic-containers" | "database";
  readonly http: { readonly method: string; readonly path: string };
  readonly summary: string;
  readonly description?: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly params: ReadonlyArray<ParamMeta>;
  readonly body?: BodyMeta;
  readonly response: ResponseMeta;
  /** Default fields, from the overlay's views; secrets are never in it. */
  readonly view?: ReadonlyArray<string>;
  readonly secretFields: ReadonlyArray<string>;
  readonly dx: DxMeta;
}

/** A list a picker reads: what to call, and which fields name a row. */
export interface PickSource {
  readonly id: string;
  readonly response: ResponseMeta;
}

/** One family's slice of the catalogue, loaded when one of its commands runs. */
export interface FamilyCatalogue {
  readonly commands: ReadonlyArray<CommandMeta>;
}

/** What the root knows of a family without loading its slice: enough for dispatch, the landing and `search`. */
export interface FamilyIndex {
  readonly name: string;
  readonly description: string;
  /** Generated whole; otherwise its commands are mounted inside a hand-written family. */
  readonly generated: boolean;
  readonly leaves: ReadonlyArray<{
    /** Below the family: `zone check-availability`. */
    readonly leaf: string;
    readonly summary: string;
    readonly aliases: ReadonlyArray<string>;
  }>;
}

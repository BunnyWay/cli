/**
 * A settings group: related settings on one resource, like a video library's
 * token authentication (signed embeds, signed CDN URLs, IP binding) or a pull
 * zone's caching (smart cache, stale content, a cache time). The overlay
 * declares each group; this is what every group has in common.
 *
 * The state is one boolean per switch and one value per value setting. Which
 * switches a change touches, and the body that makes any change, are pure
 * functions of the declaration.
 */
import { Schema } from "effect";

/** An integer enum's wire values and their names, in the same order. */
export interface EnumMeta {
  readonly values: ReadonlyArray<number>;
  readonly names: ReadonlyArray<string>;
}

/** Where a setting's state is read: a field of `read`'s response, or one reached through a link. */
export type StateSource = string | { readonly via: string; readonly command: string; readonly field: string };

/** What a value setting holds, from its `set` field in the IR. */
export type ValueType = "integer" | "number" | "string" | "choice" | "list";

/** A group's settings, as the IR declares them, and the resource they're on (`library`). */
export interface SettingsGroup {
  readonly resource: string;
  /** The command whose body carries the settings, and the one that reads them. */
  readonly update: string;
  readonly read: string;
  /** Switch → body field, and where its state is read. */
  readonly options: Readonly<Record<string, { readonly field: string; readonly state: StateSource }>>;
  /** What bare `enable` / `disable` touch. */
  readonly defaults: ReadonlyArray<string>;
  /** Value → body field, where its state is read, its type, and an integer enum's names. */
  readonly values: Readonly<
    Record<
      string,
      { readonly field: string; readonly state: StateSource; readonly type: ValueType; readonly enum?: EnumMeta }
    >
  >;
}

const valueSchema = (type: ValueType, names?: ReadonlyArray<string>): Schema.Top => {
  switch (type) {
    case "integer":
      return Schema.Int;
    case "number":
      return Schema.Finite;
    case "list":
      return Schema.Array(Schema.String);
    case "choice":
      return names && names.length > 0 ? Schema.Literals(names as [string, ...string[]]) : Schema.String;
    default:
      return Schema.String;
  }
};

/** The state of a group: each switch on or off, each value as it is (null when the API has none). */
export const settingsState = (
  options: ReadonlyArray<string>,
  values: Readonly<Record<string, { readonly type: ValueType; readonly names?: ReadonlyArray<string> }>> = {},
) =>
  Schema.Struct({
    ...Object.fromEntries(options.map((option) => [option, Schema.Boolean])),
    ...Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        Schema.NullOr(valueSchema(value.type, value.names) as Schema.Codec<unknown>),
      ]),
    ),
  });

export type SettingsState = Readonly<Record<string, unknown>>;

/** Which switches a change asks for: each switch's flag, given or not. */
export type Asked = Readonly<Record<string, unknown>>;

/** The switches a change touches: the ones asked for, or the group's defaults when none are. */
export const chosen = (asked: Asked, defaults: ReadonlyArray<string>) => {
  const named = Object.entries(asked)
    .filter(([, on]) => on === true)
    .map(([option]) => option);

  return named.length > 0 ? named : defaults;
};

/** The update body that turns `options` on or off. */
export const changeBody = (fields: Readonly<Record<string, string>>, options: ReadonlyArray<string>, on: boolean) =>
  Object.fromEntries(options.flatMap((option) => (fields[option] ? [[fields[option], on]] : [])));

/**
 * The update body that sets the values given, and leaves the rest alone. An
 * enum is sent by name: the command's input codec maps it to its wire value.
 */
export const valuesBody = (group: SettingsGroup, given: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(group.values).flatMap(([name, value]) =>
      given[name] === undefined ? [] : [[value.field, given[name]]],
    ),
  );

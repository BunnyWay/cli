import { Brand, Data, Option, type Redacted, Schema } from "effect";
import {
  byName,
  type ScriptVariable,
  type VariableId,
} from "../../script/domain/script.ts";

/** What identifies a secret within its script. */
export const SecretId = Schema.Number.pipe(
  Schema.int(),
  Schema.brand("SecretId"),
);
export type SecretId = typeof SecretId.Type;

/** A value a script reads from its environment that the API never gives back. */
export interface Secret {
  readonly id: SecretId;
  /** As stored. */
  readonly name: string;
}

/**
 * One name in a script's environment. A variable has a value that can be
 * read; a secret has none here, because nothing can read it back.
 */
export type EnvEntry =
  | {
      readonly _tag: "Variable";
      readonly id: VariableId;
      readonly name: string;
      /** None when the variable was declared without a value. */
      readonly value: Option.Option<string>;
    }
  | { readonly _tag: "Secret"; readonly id: SecretId; readonly name: string };

/** A script's environment: its variables and its secrets as one list, in order of name. */
export const environmentOf = (
  variables: ReadonlyArray<ScriptVariable>,
  secrets: ReadonlyArray<Secret>,
): ReadonlyArray<EnvEntry> =>
  [
    ...variables.map(
      (variable): EnvEntry => ({
        _tag: "Variable",
        id: variable.id,
        name: variable.name,
        value: variable.defaultValue,
      }),
    ),
    ...secrets.map(
      (secret): EnvEntry => ({
        _tag: "Secret",
        id: secret.id,
        name: secret.name,
      }),
    ),
  ].sort(byName);

/**
 * The entry a name means: the first whose name is that one without regard
 * to case, in the environment's order. The API tells `Foo` from `FOO`; the
 * commands do not, and where a script holds both, the one that sorts first
 * is taken, a variable before a secret of the same spelling.
 */
export const findEntry = (
  entries: ReadonlyArray<EnvEntry>,
  name: string,
): Option.Option<EnvEntry> =>
  Option.fromNullable(
    entries.find((entry) => entry.name.toUpperCase() === name.toUpperCase()),
  );

/**
 * A name as the commands write it: in upper case. The API keeps the
 * spelling it is sent, so this is the commands' rule and not the API's.
 */
export type EnvName = string & Brand.Brand<"EnvName">;
const EnvNameBrand = Brand.nominal<EnvName>();

/** The name a write sends for what the user typed. */
export const envName = (typed: string): EnvName =>
  EnvNameBrand(typed.toUpperCase());

/**
 * One entry to write. A secret's value is wrapped from the moment it is one,
 * so that nothing that prints an entry, or a plan made of them, shows it.
 */
export type EntryToSet =
  | { readonly secret: false; readonly name: EnvName; readonly value: string }
  | {
      readonly secret: true;
      readonly name: EnvName;
      readonly value: Redacted.Redacted<string>;
    };

const SECRET_NAME =
  /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|_KEY|^KEY$)/;

/** A guess, from the name alone, that a value is a credential. */
export const looksSecret = (name: string): boolean =>
  SECRET_NAME.test(name.toUpperCase());

/**
 * An entry of the other kind that holds the name, without regard to case:
 * any such entry, wherever it sorts. Setting one name refuses on it, since
 * nothing turns a variable into a secret or back.
 */
export const heldByOtherKind = (
  entries: ReadonlyArray<EnvEntry>,
  name: EnvName,
  secret: boolean,
): Option.Option<EnvEntry> =>
  Option.fromNullable(
    entries.find(
      (entry) =>
        entry.name.toUpperCase() === name &&
        (entry._tag === "Secret") !== secret,
    ),
  );

/** The name is held by an entry of the other kind. */
export class EnvNameConflict extends Data.TaggedError("EnvNameConflict")<{
  readonly name: EnvName;
  /** What holds it. */
  readonly heldAs: EnvEntry["_tag"];
}> {}

/** The name asked for is not in the script's environment. */
export class EnvEntryNotFound extends Data.TaggedError("EnvEntryNotFound")<{
  readonly name: string;
}> {}

/**
 * A `.env` file of variables: one `NAME=value` per line, each value written
 * as it is stored, with no quoting, and a final newline. A variable with no
 * value gives `NAME=`. Secrets are not part of it: their values cannot be read.
 */
export const envFileText = (
  variables: ReadonlyArray<Pick<ScriptVariable, "name" | "defaultValue">>,
): string =>
  `${variables
    .map(
      (variable) =>
        `${variable.name}=${Option.getOrElse(variable.defaultValue, () => "")}`,
    )
    .join("\n")}\n`;

/**
 * The pieces an action's input Schema is built from. The generator writes
 * every action's input Schema into `generated/inputs.ts` from the IR, out of
 * these, and the models check object invariants with the same `rules`. So a
 * rule the IR states is checked by one function, wherever it applies.
 */
import type * as Ir from "@bunny.net/ir";
import { Schema } from "effect";

/** What a `local` field holds once the interface has read it: each file's path (with `/`) and bytes. */
export const LocalFiles = Schema.Array(Schema.Struct({ path: Schema.String, bytes: Schema.Uint8Array }));
export type LocalFiles = typeof LocalFiles.Type;

/**
 * A file under a directory, listed but not read: its path relative to the
 * directory (with `/`) and its size from a stat. `LocalFile` reads it, at
 * `localPath(directory, path)`, when its turn comes.
 */
export const LocalEntry = Schema.Struct({ path: Schema.String, size: Schema.Number });
export type LocalEntry = typeof LocalEntry.Type;

/**
 * What a `local: "directory"` field holds: the directory as given (where
 * the local ports work, such as the git repository it's in), and every file
 * under it, listed but not read, so a large build output isn't in memory.
 */
export const LocalDirectory = Schema.Struct({
  path: Schema.String,
  files: Schema.Array(LocalEntry),
  /**
   * Symbolic links met under it, relative to it (with `/`). Their files are
   * listed as any others; an action that mustn't publish through one (an Edge
   * Script's assets, a site) refuses them.
   */
  links: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type LocalDirectory = typeof LocalDirectory.Type;

/**
 * What a `local: "ranges"` field holds: the file, not yet read. `path` is
 * as given (for `LocalFile` to read ranges of), `name` its last part, `size`
 * from a stat.
 */
export const LocalFileRef = Schema.Struct({ path: Schema.String, name: Schema.String, size: Schema.Number });
export type LocalFileRef = typeof LocalFileRef.Type;

/** A string the whole of which matches `regex`; `message` when it doesn't. */
export const matching = (regex: string, message: string) => {
  const pattern = new RegExp(`^(?:${regex})$`);
  return Schema.String.pipe(Schema.check(Schema.makeFilter((value) => (pattern.test(value) ? undefined : message))));
};

/** Whether a clause holds for a value's fields: the answers so far, an action's input, or a model. */
export const holds = (clause: Ir.Clause, value: object) => {
  const field = (value as Readonly<Record<string, unknown>>)[clause.field];
  if ("set" in clause) return (field !== undefined) === clause.set;
  if ("equals" in clause) return field === clause.equals;
  return field !== clause.notEquals;
};

/** A rule stated as data: its message when every clause holds. */
export type DataRule = Pick<Ir.Invariant, "when" | "message">;

/** A rule's problem with a value, if it has one. */
export const problem = (rule: DataRule, value: object): string | undefined =>
  rule.when.every((clause) => holds(clause, value)) ? rule.message : undefined;

/** A rule as code: a named rule handler, or a model's own check. Returns the problem, if any. */
export type CodeRule<A extends object = object> = (value: A) => string | undefined;

/** The first problem a list of rules finds, in order. */
export const firstProblem = <A extends object>(
  list: ReadonlyArray<DataRule | CodeRule<A>>,
  value: A,
): string | undefined => {
  for (const rule of list) {
    const found = typeof rule === "function" ? rule(value) : problem(rule, value);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** One Schema check for a list of rules: the first that holds is the problem. */
export const rules = (...list: ReadonlyArray<DataRule | CodeRule>) =>
  Schema.makeFilter((value: object) => firstProblem(list, value));

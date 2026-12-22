/**
 * Values that point at other objects in a deploy. A front end turns its own
 * syntax (`${pullzones.cdn.url}` in bunny.jsonc) into these, and the deploy
 * engine fills them in once the object they name exists.
 */
import { Effect } from "effect";

/** An output of another declared object: `ref("pullzones.cdn", "url")`. */
export interface Ref {
  readonly _tag: "Ref";
  /** `section.key`, e.g. `storage.assets`. */
  readonly resource: string;
  readonly output: string;
}

/** Text with refs inside: `https://${ref}/api`. */
export interface Template {
  readonly _tag: "Template";
  readonly parts: ReadonlyArray<string | Ref>;
}

export type Outputs = Readonly<Record<string, string | number | undefined>>;

export const ref = (resource: string, output: string): Ref => ({ _tag: "Ref", resource, output });

export const template = (parts: ReadonlyArray<string | Ref>): Template => ({ _tag: "Template", parts });

const tagged = (value: unknown, tag: string) =>
  typeof value === "object" && value !== null && (value as { _tag?: unknown })._tag === tag;

export const isRef = (value: unknown): value is Ref => tagged(value, "Ref");
export const isTemplate = (value: unknown): value is Template => tagged(value, "Template");

/** Every ref inside a value, at any depth. */
export const refsOf = (value: unknown): ReadonlyArray<Ref> => {
  if (isRef(value)) return [value];
  if (isTemplate(value)) return value.parts.filter(isRef);
  if (Array.isArray(value)) return value.flatMap(refsOf);
  if (typeof value === "object" && value !== null && !(value instanceof Uint8Array)) {
    return Object.values(value).flatMap(refsOf);
  }

  return [];
};

/** How a value reads in a plan: refs as bunny.jsonc writes them. */
export const show = (value: unknown): string => {
  if (isRef(value)) return `\${${value.resource}.${value.output}}`;
  if (isTemplate(value)) return value.parts.map(show).join("");
  return String(value);
};

/** A value with every ref filled in, or the refs still waiting on objects that don't exist yet. */
export type Resolved<T = unknown> =
  | { readonly _tag: "value"; readonly value: T }
  | { readonly _tag: "pending"; readonly refs: ReadonlyArray<Ref> };

/**
 * Fill in refs. `lookup` returns an output, `undefined` when the object
 * doesn't exist yet, or an Effect for outputs made on demand (a token).
 */
export const resolveValue = <E, R>(
  value: unknown,
  lookup: (ref: Ref) => Effect.Effect<string | number | undefined, E, R>,
): Effect.Effect<Resolved, E, R> =>
  Effect.gen(function* () {
    const pending: Ref[] = [];
    const fill = (input: unknown): Effect.Effect<unknown, E, R> =>
      Effect.gen(function* () {
        if (isRef(input)) {
          const found = yield* lookup(input);
          if (found === undefined) pending.push(input);
          return found;
        }
        if (isTemplate(input)) {
          const parts = yield* Effect.forEach(input.parts, fill);
          return parts.map((part) => String(part ?? "")).join("");
        }
        if (Array.isArray(input)) return yield* Effect.forEach(input, fill);
        if (typeof input === "object" && input !== null && !(input instanceof Uint8Array)) {
          const entries = yield* Effect.forEach(Object.entries(input), ([key, inner]) =>
            Effect.map(fill(inner), (filled) => [key, filled] as const),
          );
          return Object.fromEntries(entries);
        }
        return input;
      });
    const filled = yield* fill(value);

    return pending.length > 0 ? { _tag: "pending", refs: pending } : { _tag: "value", value: filled };
  });

/** One declared field against what exists, by its shape: a scalar, a link, a file, a map, records or a list. */
import type * as Ir from "@bunny.net/ir";
import { Effect } from "effect";
import type { Ports } from "../business-object.ts";
import { DeployError } from "../errors.ts";
import { ref, show } from "../refs.ts";
import type { Declaration, Resolve, Send } from "./types.ts";
import { at, exactly, isPlain, list, same, shapeOf, textOf } from "./values.ts";

interface Compared {
  readonly change?: string;
  readonly send?: Send;
}

type Comparison = Effect.Effect<Compared, DeployError, Ports>;

/** A field being compared, and what its comparison needs. */
interface Field {
  readonly declaration: Declaration;
  readonly field: Ir.DeployField;
  /** As declared, refs and all. */
  readonly raw: unknown;
  readonly creating: boolean;
  /** What the document has, or nothing for a create. */
  readonly have: unknown;
  readonly meta: Ir.ObjectField;
  readonly immutable: boolean;
  readonly refuse: (message: string) => DeployError;
  readonly resolve: Resolve;
  readonly updateSecrets: boolean;
}

/** A link or one of a group: the option and the entry it names, or the value. */
const compareChoice = ({ field, raw, creating, resolve, have, immutable, refuse }: Field): Comparison =>
  Effect.gen(function* () {
    const label = field.oneOf ?? field.key;
    // A link reads as the option and the entry it names: `storage.assets`, `script.api`.
    const option = field.oneOf !== undefined ? field.key.slice(field.oneOf.length + 1) : field.link?.section;
    const shown = field.link ? `${option}.${String(raw)}` : show(raw);
    const send: Send = field.link ? { kind: "link", field } : { kind: "value", field };
    if (creating) return { change: `${label} ${shown}`, send };
    const wanted = yield* resolve(field.link ? ref(`${field.link.section}.${String(raw)}`, field.link.output) : raw);
    if (wanted._tag === "value" && same(wanted.value, have)) return {};
    if (immutable) return yield* refuse(`${label} can't change after creation`);
    return { change: `${label} → ${shown}`, send };
  });

/** A local file, by its text against the document's. */
const compareFile = ({ field, raw, creating, have, immutable, refuse }: Field): Comparison =>
  Effect.gen(function* () {
    if (!creating && textOf(raw) === (have ?? "")) return {};
    if (!creating && immutable) return yield* refuse(`${field.key} can't change after creation`);
    // Named for what it fills (`code`), not the path bunny.jsonc gives.
    return { change: field.input, send: { kind: "value", field } };
  });

/** A local directory: synced on every deploy, since only the sync can tell what changed. */
const compareDirectory = ({ field }: Field): Comparison =>
  Effect.succeed({ change: `${field.key} (sync)`, send: { kind: "value", field } });

/** A map, per key; secrets by name only, unless they're being resent. */
const compareMap = ({ field, raw, creating, have, immutable, refuse, resolve, updateSecrets }: Field): Comparison =>
  Effect.gen(function* () {
    const rows = (have ?? []) as ReadonlyArray<unknown>;
    const current = new Map(
      rows.map((row) =>
        field.entries
          ? [
              String((row as Record<string, unknown>)[field.entries.key]),
              field.entries.value ? (row as Record<string, unknown>)[field.entries.value] : undefined,
            ]
          : [String(row), undefined],
      ),
    );
    const keys: string[] = [];
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (field.secret) {
        if (updateSecrets || !current.has(key)) keys.push(key);
        continue;
      }
      const resolved = yield* resolve(value);
      if (resolved._tag === "pending" || (current.get(key) ?? null) !== resolved.value) keys.push(key);
    }
    if (keys.length === 0) return {};
    if (!creating && immutable) return yield* refuse(`${field.key} can't change after creation`);
    return { change: `${field.key} ${keys.join(", ")}`, send: { kind: "entries", field, keys } };
  });

/** Records by name: what's added, and per record what differs. */
const compareRecords = ({
  declaration,
  field,
  raw,
  creating,
  have,
  meta,
  immutable,
  refuse,
  resolve,
}: Field): Comparison =>
  Effect.gen(function* () {
    const nameKey = field.records?.key ?? "name";
    const rows = (creating ? [] : ((have ?? []) as ReadonlyArray<Record<string, unknown>>)).filter(isPlain);
    const byName = new Map(rows.map((row) => [String(row[nameKey]), row]));
    const declared = raw as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    const keys = new Map((meta.fields ?? []).map((inner) => [inner.key, inner]));
    const added: string[] = [];
    const changed: string[] = [];
    for (const [name, record] of Object.entries(declared)) {
      const row = byName.get(name);
      if (!row) {
        const missing = [...keys.values()].filter((inner) => inner.toAdd && record[inner.key] === undefined);
        if (missing.length > 0) {
          return yield* refuse(
            `${field.key}.${name} needs ${missing.map((inner) => inner.key).join(" and ")} to be added`,
          );
        }
        added.push(name);
        continue;
      }
      const differences: string[] = [];
      for (const [key, value] of Object.entries(record)) {
        const inner = keys.get(key);
        if (!inner || inner.local || value === undefined) continue;
        const current = row[key];
        if (inner.type === "map") {
          // By name: values may be secrets, so a plan never shows them.
          const now = (current ?? {}) as Readonly<Record<string, unknown>>;
          const names: string[] = [];
          for (const [entry, wanted] of Object.entries(value as Record<string, unknown>)) {
            const resolved = yield* resolve(wanted);
            if (resolved._tag === "pending" || (now[entry] ?? null) !== resolved.value) names.push(entry);
          }
          if (names.length > 0) differences.push(`${key} ${names.join(", ")}`);
          continue;
        }
        const resolved = yield* resolve(value);
        if (resolved._tag === "value" && exactly(resolved.value, current)) continue;
        if (inner.once) {
          return yield* refuse(`${field.key}.${name}.${key} is ${list(current)} and can't change once it's added`);
        }
        differences.push(`${key} ${list(current)} → ${list(value)}`);
      }
      if (differences.length > 0) changed.push(`${name} ${differences.join(", ")}`);
    }
    // One the file adds and one only the object has reads as a rename: adding would run both.
    const unlisted = rows.map((row) => String(row[nameKey])).filter((name) => !(name in declared));
    const [first] = added;
    const [other] = unlisted;
    if (!creating && first !== undefined && other !== undefined) {
      return yield* refuse(
        `${field.key} has "${first}", which the ${declaration.object.object.singular} doesn't, and the ${declaration.object.object.singular} has "${other}", which bunny.jsonc doesn't: that looks like a rename, and deploy would run both. If you renamed it, put the old name back; to keep both, add "${other}" to ${field.key} too`,
      );
    }
    const names = [...added, ...changed.map((each) => each.split(" ")[0] as string)];
    if (names.length === 0) return {};
    if (!creating && immutable) return yield* refuse(`${field.key} can't change after creation`);
    const change = creating
      ? `${field.key} ${added.join(", ")}`
      : [...added.map((name) => `${field.key} + ${name}`), ...changed.map((each) => `${field.key}.${each}`)].join("; ");
    return { change, send: { kind: "records", field, names } };
  });

/** A list that's only added to. */
const compareAdded = ({ field, raw, creating, have, immutable, refuse, resolve }: Field): Comparison =>
  Effect.gen(function* () {
    // Only what's missing is sent: entries already there (or added by hand) are left alone.
    const current = new Set(((have ?? []) as ReadonlyArray<unknown>).map(String));
    const indexes: number[] = [];
    const labels: string[] = [];
    for (const [index, item] of (raw as ReadonlyArray<unknown>).entries()) {
      const resolved = yield* resolve(item);
      if (resolved._tag === "value" && current.has(String(resolved.value))) continue;
      indexes.push(index);
      labels.push(resolved._tag === "value" ? String(resolved.value) : "(pending)");
    }
    if (indexes.length === 0) return {};
    if (!creating && immutable) return yield* refuse(`${field.key} can't change after creation`);
    return { change: `${field.key} + ${labels.join(", ")}`, send: { kind: "items", field, indexes } };
  });

/** Anything else: a scalar or a list as a whole, or one that can only grow. */
const compareValue = ({ field, raw, creating, have, immutable, refuse, resolve }: Field): Comparison =>
  Effect.gen(function* () {
    if (creating) return { change: `${field.key} ${list(raw)}`, send: { kind: "value", field } };
    const wanted = yield* resolve(raw);
    const want = wanted._tag === "value" ? wanted.value : undefined;
    if (wanted._tag === "value" && same(want, have)) return {};
    if (immutable) {
      return yield* refuse(
        `${field.key} is ${list(have)} and can't change after creation. Remove the id to create a new one.`,
      );
    }
    if (field.merge === "grow") {
      const before = (have ?? []) as ReadonlyArray<unknown>;
      const after = (want ?? []) as ReadonlyArray<unknown>;
      const removed = before.filter((item) => !after.includes(item));
      if (removed.length > 0) {
        return yield* refuse(`${field.key} can only grow. ${removed.join(", ")} can't be removed.`);
      }
      return {
        change: `${field.key} + ${after.filter((item) => !before.includes(item)).join(", ")}`,
        send: { kind: "grow", field, have: before },
      };
    }

    return { change: `${field.key} ${list(have)} → ${list(raw)}`, send: { kind: "value", field } };
  });

/**
 * One field against the object's document, or against nothing for a create:
 * what the plan says about it, and what it sends. Fails on a change the
 * object can't take.
 */
export const compare = (
  declaration: Declaration,
  field: Ir.DeployField,
  document: unknown,
  resolve: Resolve,
  updateSecrets: boolean,
): Comparison =>
  Effect.gen(function* () {
    const creating = document === undefined;
    const raw = declaration.values[field.key];
    const { kind, immutable, meta } = shapeOf(declaration.object, field);
    const have = creating ? undefined : at(document, field.at);
    const refuse = (message: string) => new DeployError({ resource: declaration.id, message });
    const context: Field = { declaration, field, raw, creating, have, meta, immutable, refuse, resolve, updateSecrets };

    if (field.link || field.oneOf !== undefined) return yield* compareChoice(context);
    if (kind === "file") return yield* compareFile(context);
    if (kind === "directory") return yield* compareDirectory(context);
    if (kind === "map") return yield* compareMap(context);
    if (kind === "records") return yield* compareRecords(context);
    if (kind === "list" && field.merge === "add") return yield* compareAdded(context);

    return yield* compareValue(context);
  });

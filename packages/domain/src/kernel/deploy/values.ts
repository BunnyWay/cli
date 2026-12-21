/** Values as the engine reads, compares and shows them. */
import type * as Ir from "@bunny.net/ir";
import { Effect } from "effect";
import type { Ports } from "../business-object.ts";
import type { DeployError } from "../errors.ts";
import type { DeployObject } from "../from-ir.ts";
import { isRef, isTemplate, type Outputs, show } from "../refs.ts";
import type { Resolve } from "./types.ts";

/** A dotted path into a document: `connection.hostname`. */
export const at = (value: unknown, path: string) =>
  path.split(".").reduce<unknown>((inner, part) => (inner as Record<string, unknown> | undefined)?.[part], value);

/** A value as a plan shows it: lists joined, nothing as "none". */
export const list = (value: unknown) =>
  [value]
    .flat()
    .map((item) => (item === undefined || item === null ? "" : show(item)))
    .join(", ") || "none";

export const same = (a: unknown, b: unknown) =>
  Array.isArray(a) || Array.isArray(b)
    ? [...((a as unknown[]) ?? [])].sort().join() === [...((b as unknown[]) ?? [])].sort().join()
    : (a ?? null) === (b ?? null);

/** Equal as sent: a list in its order (a container's command), anything else by value. */
export const exactly = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A plain object of values (a record's keys), not a ref, a template or bytes. */
export const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !isRef(value) &&
  !isTemplate(value) &&
  !(value instanceof Uint8Array);

const PENDING = Symbol("pending");

/** A record with what's known filled in, and what waits on objects made later left out. */
export const settled = (value: unknown, resolve: Resolve): Effect.Effect<unknown, DeployError, Ports> =>
  Effect.gen(function* () {
    if (isPlain(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        const filled = yield* settled(inner, resolve);
        if (filled !== PENDING) out[key] = filled;
      }
      return out;
    }
    const resolved = yield* resolve(value);
    return resolved._tag === "value" ? resolved.value : PENDING;
  });

export const outputsOf = (object: DeployObject, document: unknown): Outputs =>
  Object.fromEntries(
    Object.entries(object.deploy.outputs).map(([name, path]) => {
      const value = at(document, path);
      return [name, typeof value === "string" || typeof value === "number" ? value : undefined];
    }),
  );

/** What a field is, from the action field it feeds. */
export const shapeOf = (object: DeployObject, field: Ir.DeployField) => {
  const meta = (object.createFields.get(field.input) ?? object.updateFields.get(field.input)) as Ir.ObjectField;
  const kind =
    meta.local === "file"
      ? "file"
      : meta.local === "directory"
        ? "directory"
        : meta.type === "list" || meta.type === "map" || meta.type === "records"
          ? meta.type
          : ("scalar" as const);

  return { meta, kind, immutable: !object.updateFields.has(field.input) };
};

/**
 * The keys that go with a local directory: the others under its parent
 * (`assets.binding` beside `assets.directory`). A directory is synced on
 * every deploy, since only the sync can tell what changed, and they're sent
 * with it, never compared on their own.
 */
export const companionsOf = (fields: ReadonlyArray<Ir.DeployField>, directory: Ir.DeployField) => {
  const parent = directory.key.includes(".") ? directory.key.slice(0, directory.key.lastIndexOf(".") + 1) : undefined;
  return parent === undefined
    ? []
    : fields.filter(
        (field) =>
          field.key !== directory.key && field.key.startsWith(parent) && !field.key.slice(parent.length).includes("."),
      );
};

export const textOf = (files: unknown) =>
  (files as ReadonlyArray<{ readonly bytes: Uint8Array }>).map((file) => new TextDecoder().decode(file.bytes)).join("");

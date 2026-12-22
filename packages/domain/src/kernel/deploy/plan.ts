/** `plan`: read what exists, order the declarations, and say what each one changes. Nothing is written. */
import type * as Ir from "@bunny.net/ir";
import { Effect } from "effect";
import { DeployError } from "../errors.ts";
import { type Outputs, type Ref, resolveValue } from "../refs.ts";
import { compare } from "./compare.ts";
import { decodeId, decodeInput, encodeDocument, failWith } from "./failures.ts";
import { order } from "./order.ts";
import {
  type Declaration,
  type Entry,
  GENERATED,
  type Plan,
  type PlanOptions,
  type Resolve,
  type Send,
  type Step,
} from "./types.ts";
import { at, companionsOf, outputsOf, settled, shapeOf } from "./values.ts";

/** A stand-in for a value that isn't known yet, so a create's input can be checked now. */
const standIn = (meta: Ir.ObjectField) => (meta.type === "integer" ? 1 : "pending");

/** Check a create's input before anything is sent: what's required, then the action's rules. */
const checkCreate = (declaration: Declaration, given: ReadonlyArray<Ir.DeployField>, resolve: Resolve) =>
  Effect.gen(function* () {
    const { object, values } = declaration;
    const missing = object.deploy.fields.filter(
      (field) => object.createFields.get(field.input)?.required === true && values[field.key] === undefined,
    );
    if (missing.length > 0) {
      return yield* new DeployError({
        resource: declaration.id,
        message: `Set ${missing.map((field) => field.key).join(", ")} to create it`,
      });
    }
    const input: Record<string, unknown> = { [object.deploy.name]: declaration.name };
    for (const field of given) {
      const meta = object.createFields.get(field.input);
      if (!meta) continue;
      const raw = values[field.key];
      if (field.link || meta.local) {
        input[field.input] = field.link ? standIn(meta) : raw;
        continue;
      }
      const fill = (value: unknown) =>
        Effect.map(resolve(value), (resolved) => (resolved._tag === "value" ? resolved.value : "pending"));
      if (meta.type === "records") {
        input[field.input] = yield* settled(raw, resolve);
        continue;
      }
      input[field.input] =
        meta.type === "map"
          ? Object.fromEntries(
              yield* Effect.forEach(Object.entries(raw as Record<string, unknown>), ([key, value]) =>
                Effect.map(fill(value), (filled) => [key, filled] as const),
              ),
            )
          : meta.type === "list"
            ? yield* Effect.forEach(raw as ReadonlyArray<unknown>, fill)
            : yield* Effect.map(resolve(raw), (resolved) =>
                resolved._tag === "value" ? resolved.value : standIn(meta),
              );
    }
    yield* decodeInput(declaration.id, object.create.input, input);
  });

const planOne = (declaration: Declaration, document: unknown, resolve: Resolve, updateSecrets: boolean) =>
  Effect.gen(function* () {
    const { object, values } = declaration;
    const given = object.deploy.fields.filter((field) => values[field.key] !== undefined);
    for (const group of new Set(given.flatMap((field) => (field.oneOf === undefined ? [] : [field.oneOf])))) {
      if (given.filter((field) => field.oneOf === group).length > 1) {
        const options = object.deploy.fields
          .filter((field) => field.oneOf === group)
          .map((field) => field.key.slice(group.length + 1));
        return yield* new DeployError({
          resource: declaration.id,
          message: `${group} takes exactly one of: ${options.join(", ")}`,
        });
      }
    }
    const name = document === undefined ? declaration.name : String(at(document, object.deploy.outputs.name ?? "name"));
    if (document !== undefined && declaration.givenName !== undefined && declaration.givenName !== name) {
      return yield* new DeployError({ resource: declaration.id, message: `name is ${name} and can't be changed here` });
    }
    if (document === undefined) yield* checkCreate(declaration, given, resolve);

    // Keys beside a local directory go with it, uncompared: `assets.binding` with `assets.directory`.
    const along = new Set(
      given
        .filter((field) => shapeOf(object, field).kind === "directory")
        .flatMap((field) => companionsOf(object.deploy.fields, field).map((each) => each.key)),
    );
    const compared = yield* Effect.forEach(
      given.filter((field) => !along.has(field.key)),
      (field) => compare(declaration, field, document, resolve, updateSecrets),
    );
    const alongSends: ReadonlyArray<Send> = given
      .filter((field) => along.has(field.key))
      .map((field) => ({ kind: "value", field }));
    const changes = compared.flatMap((each) => (each.change ? [each.change] : []));
    const step: Step = {
      id: declaration.id,
      section: declaration.section,
      key: declaration.key,
      name,
      action: document === undefined ? "create" : changes.length > 0 ? "update" : "unchanged",
      changes,
    };
    if (step.action === "update" && !object.update) {
      return yield* new DeployError({
        resource: declaration.id,
        message: `a ${object.object.singular} can't be changed`,
      });
    }

    return {
      step,
      declaration,
      sends: [...compared.flatMap((each) => (each.send ? [each.send] : [])), ...alongSends],
    } satisfies Entry;
  });

/** Check a ref names a declared object and an output it has. */
const checkRef = (byId: ReadonlyMap<string, Declaration>, each: Ref) => {
  const target = byId.get(each.resource);
  if (!target) return `refers to ${each.resource}, which isn't declared`;
  const { outputs, generated = {} } = target.object.deploy;
  if (!(each.output in outputs) && !(each.output in generated)) {
    return `${each.resource} has no "${each.output}" (it has ${[...Object.keys(outputs), ...Object.keys(generated)].join(", ")})`;
  }
  return undefined;
};

/** Read what exists: the object through its read handler, as its document. */
const readExisting = (declaration: Declaration) =>
  Effect.gen(function* () {
    const { object } = declaration;
    const id = yield* decodeId(declaration.id, object, declaration.objectId);
    const found = yield* object.read(id).pipe(
      Effect.mapError((error) =>
        error._tag === "ObjectNotFound"
          ? new DeployError({
              resource: declaration.id,
              message: `id ${String(declaration.objectId)} doesn't exist on this account. Remove the id to create it, or fix it.`,
            })
          : failWith(declaration.id)(error),
      ),
    );

    return yield* encodeDocument(declaration.id, object, found);
  });

export const plan = (declarations: ReadonlyArray<Declaration>, options: PlanOptions = {}) =>
  Effect.gen(function* () {
    const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
    const documents = new Map<string, unknown>();
    const known = new Map<string, Outputs>();
    yield* Effect.forEach(
      declarations.filter((declaration) => declaration.objectId !== undefined),
      (declaration) =>
        Effect.map(readExisting(declaration), (document) => {
          documents.set(declaration.id, document);
          known.set(declaration.id, outputsOf(declaration.object, document));
        }),
      { concurrency: 4 },
    );

    const sorted = yield* order(declarations);
    const entries: Entry[] = [];
    for (const declaration of sorted) {
      const resolve: Resolve = (value) =>
        resolveValue(value, (each) =>
          Effect.gen(function* () {
            const problem = checkRef(byId, each);
            if (problem) return yield* new DeployError({ resource: declaration.id, message: problem });
            const outputs = known.get(each.resource);
            // Generated outputs (tokens) are only made at apply time, and only when used.
            if (outputs && each.output in (byId.get(each.resource)?.object.deploy.generated ?? {})) return GENERATED;

            return outputs?.[each.output];
          }),
        );
      entries.push(yield* planOne(declaration, documents.get(declaration.id), resolve, options.updateSecrets ?? false));
    }

    return { steps: entries.map((entry) => entry.step), entries, known } satisfies Plan;
  });

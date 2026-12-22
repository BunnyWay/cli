/** `apply`: run each planned step's create or update, then the values that waited on objects made later. */
import type * as Ir from "@bunny.net/ir";
import { Effect } from "effect";
import type { DomainFailure } from "../business-object.ts";
import { DeployError } from "../errors.ts";
import { type Ref, ref, resolveValue } from "../refs.ts";
import { decodeId, decodeInput, encodeDocument, failWith } from "./failures.ts";
import { type Applied, type Entry, GENERATED, type Plan, type Resolve, type Step } from "./types.ts";
import { outputsOf, settled, shapeOf } from "./values.ts";

export interface ApplyOptions<E = never, R = never> {
  /** Called before each step runs, e.g. to show progress. */
  readonly onStep?: (step: Step) => Effect.Effect<void, E, R>;
  /** Called after each step succeeds. */
  readonly onApplied?: (applied: Applied) => Effect.Effect<void, E, R>;
  /**
   * Called as soon as an object is made, even if a later part of its create
   * fails (setting a script's secrets), so its id is never lost.
   */
  readonly onCreated?: (applied: Applied) => Effect.Effect<void, E, R>;
  /**
   * A dry run over the planning `Api` port: an output made on demand whose
   * answer is a stand-in (no token in it) reads as `<generated at deploy>`.
   */
  readonly preview?: boolean;
}

/** One entry of a map or a list waiting on an object made later, sent once everything else is. */
interface Late {
  readonly entry: Entry;
  readonly field: Ir.DeployField;
  readonly key: string;
  readonly value: unknown;
}

export const apply = <E = never, R = never>(planned: Plan, options: ApplyOptions<E, R> = {}) =>
  Effect.gen(function* () {
    const byId = new Map(planned.entries.map((entry) => [entry.declaration.id, entry.declaration]));
    const outputs = new Map(planned.known);
    const minted = new Map<string, string>();
    const later: Late[] = [];

    const lookup = (each: Ref) =>
      Effect.gen(function* () {
        const target = byId.get(each.resource);
        const current = outputs.get(each.resource);
        const generate = target?.object.generated[each.output];
        if (!generate || !target || !current) return current?.[each.output];
        const cacheKey = `${each.resource}.${each.output}`;
        const cached = minted.get(cacheKey);
        if (cached !== undefined) return cached;
        const id = yield* decodeId(each.resource, target.object, current.id);
        const answered = yield* generate(id).pipe(
          Effect.catch((error: DomainFailure) =>
            options.preview ? Effect.succeed(GENERATED) : Effect.fail(failWith(each.resource)(error)),
          ),
        );
        // A dry run's stand-in has no token in it; a real answer without one is a failure, never a blank secret.
        const made = answered || (options.preview ? GENERATED : undefined);
        if (made === undefined) {
          return yield* new DeployError({
            resource: each.resource,
            message: `no ${each.output} came back from the API`,
          });
        }
        minted.set(cacheKey, made);
        return made;
      });
    const resolve: Resolve = (value) => resolveValue(value, lookup);

    /** The action input a step sends: each field filled in now, late entries waiting on later objects queued. */
    const inputOf = (entry: Entry) =>
      Effect.gen(function* () {
        const { declaration } = entry;
        const input: Record<string, unknown> = {};
        for (const send of entry.sends) {
          const { field } = send;
          const raw = declaration.values[field.key];
          const filledIn = (value: unknown) =>
            Effect.map(resolve(value), (resolved) => (resolved._tag === "value" ? resolved.value : undefined));
          switch (send.kind) {
            case "value":
              input[field.input] = ["file", "directory"].includes(shapeOf(declaration.object, field).kind)
                ? raw
                : yield* filledIn(raw);
              break;
            case "link":
              input[field.input] = yield* filledIn(
                ref(`${field.link?.section}.${String(raw)}`, field.link?.output ?? "id"),
              );
              break;
            case "grow": {
              const want = ((yield* filledIn(raw)) ?? []) as ReadonlyArray<unknown>;
              input[field.input] = [...new Set([...send.have, ...want])];
              break;
            }
            case "entries": {
              const map: Record<string, unknown> = {};
              for (const key of send.keys) {
                const value = (raw as Record<string, unknown>)[key];
                const resolved = yield* resolve(value);
                if (resolved._tag === "value") map[key] = resolved.value;
                else if (field.late) later.push({ entry, field, key, value });
              }
              if (Object.keys(map).length > 0) input[field.input] = map;
              break;
            }
            case "records": {
              const records: Record<string, unknown> = {};
              for (const name of send.names) {
                const record = (raw as Record<string, unknown>)[name];
                const resolved = yield* resolve(record);
                if (resolved._tag === "value") {
                  records[name] = resolved.value;
                  continue;
                }
                // What's known now, and the whole entry again once what it waits on exists.
                records[name] = yield* settled(record, resolve);
                if (field.late) later.push({ entry, field, key: name, value: record });
              }
              input[field.input] = records;
              break;
            }
            case "items": {
              const items: unknown[] = [];
              for (const index of send.indexes) {
                const value = (raw as ReadonlyArray<unknown>)[index];
                const resolved = yield* resolve(value);
                if (resolved._tag === "value") items.push(resolved.value);
                else if (field.late) later.push({ entry, field, key: String(index), value });
              }
              if (items.length > 0) input[field.input] = items;
              break;
            }
          }
        }
        return input;
      });

    const update = (entry: Entry, id: unknown, input: Readonly<Record<string, unknown>>) =>
      Effect.gen(function* () {
        const { declaration } = entry;
        const action = declaration.object.update;
        if (!action) return;
        const decoded = yield* decodeInput(declaration.id, action.input, input);
        const branded = yield* decodeId(declaration.id, declaration.object, id);
        yield* action.run(branded, decoded).pipe(Effect.mapError(failWith(declaration.id)));
      });

    const applied: Applied[] = [];
    for (const entry of planned.entries) {
      const { step, declaration } = entry;
      yield* options.onStep?.(step) ?? Effect.void;
      if (step.action === "create") {
        const create = Effect.gen(function* () {
          const input = { ...(yield* inputOf(entry)), [declaration.object.deploy.name]: declaration.name };
          const decoded = yield* decodeInput(declaration.id, declaration.object.create.input, input);
          return yield* declaration.object.create.run(undefined, decoded);
        });
        const result = yield* create.pipe(
          Effect.catch((failure: DomainFailure | DeployError) =>
            Effect.gen(function* () {
              // Made, then stopped: keep its id before failing.
              if (failure._tag === "Incomplete" && failure.made !== undefined) {
                yield* options.onCreated?.({ step, outputs: { id: failure.made } }) ?? Effect.void;
              }
              return yield* Effect.fail(failure._tag === "DeployError" ? failure : failWith(step.id)(failure));
            }),
          ),
        );
        const document = yield* encodeDocument(step.id, declaration.object, result);
        const made = outputsOf(declaration.object, document);
        outputs.set(step.id, made);
        yield* options.onCreated?.({ step, outputs: made }) ?? Effect.void;
        applied.push({ step, outputs: made });
        yield* options.onApplied?.({ step, outputs: made }) ?? Effect.void;
        continue;
      }
      const current = outputs.get(step.id) ?? {};
      if (step.action === "update") {
        const input = yield* inputOf(entry);
        if (Object.keys(input).length > 0) yield* update(entry, current.id, input);
      }
      applied.push({ step, outputs: current });
      yield* options.onApplied?.({ step, outputs: current }) ?? Effect.void;
    }

    // Entries that waited on objects made after theirs, one at a time, in the order they were queued.
    for (const { entry, field, key, value } of later) {
      const resolved = yield* resolve(value);
      if (resolved._tag !== "value") continue;
      const shape = shapeOf(entry.declaration.object, field).kind;
      yield* update(entry, outputs.get(entry.step.id)?.id, {
        [field.input]: shape === "map" || shape === "records" ? { [key]: resolved.value } : [resolved.value],
      });
    }

    return applied;
  });

/** Dependency order: an object comes after what it links to or reads. */
import { Effect } from "effect";
import { DeployError } from "../errors.ts";
import { refsOf } from "../refs.ts";
import type { Declaration } from "./types.ts";

/** What a declaration must wait for: what it links to, and refs in fields that aren't late. */
const dependencies = (declaration: Declaration) => {
  const found = declaration.object.deploy.fields.flatMap((field) => {
    const value = declaration.values[field.key];
    if (value === undefined) return [];
    if (field.link) return [`${field.link.section}.${String(value)}`];
    return field.late ? [] : refsOf(value).map((each) => each.resource);
  });

  return [...new Set(found)];
};

export const order = (declarations: ReadonlyArray<Declaration>) =>
  Effect.gen(function* () {
    const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
    const sorted: Declaration[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (declaration: Declaration, trail: ReadonlyArray<string>): Effect.Effect<void, DeployError> =>
      Effect.gen(function* () {
        if (state.get(declaration.id) === "done") return;
        if (state.get(declaration.id) === "visiting") {
          return yield* new DeployError({
            resource: declaration.id,
            message: `depends on itself: ${[...trail, declaration.id].join(" → ")}`,
          });
        }
        state.set(declaration.id, "visiting");
        for (const dependency of dependencies(declaration)) {
          const target = byId.get(dependency);
          if (!target) {
            return yield* new DeployError({
              resource: declaration.id,
              message: `refers to ${dependency}, which isn't declared`,
            });
          }
          yield* visit(target, [...trail, declaration.id]);
        }
        state.set(declaration.id, "done");
        sorted.push(declaration);
      });
    for (const declaration of declarations) yield* visit(declaration, []);

    return sorted;
  });

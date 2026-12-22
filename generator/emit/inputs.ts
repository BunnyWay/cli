/** The domain's generated inputs.ts, from the IR's business objects. */
import type { BusinessObject, Ir, ObjectField } from "@bunny.net/ir";
import { upperFirst } from "../naming.ts";

/** `["storage", "zones"]`, `"create"` → `StorageZonesCreate`. */
function pascalOf(words: ReadonlyArray<string>) {
  return words
    .flatMap((word) => word.split(/[-_.\s]/))
    .map(upperFirst)
    .join("");
}

function typeKey(name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

/** The Schema a field's value decodes with. `choice` refers to a named literal Schema emitted before it. */
function fieldCode(field: ObjectField, choice: string): string {
  if (field.local) {
    return field.local === "directory" ? "LocalDirectory" : field.local === "ranges" ? "LocalFileRef" : "LocalFiles";
  }
  if (field.pattern)
    return `matching(${JSON.stringify(field.pattern.regex)}, ${JSON.stringify(field.pattern.message)})`;
  switch (field.type) {
    case "boolean":
      return "Schema.Boolean";
    case "integer":
      return "Schema.Int";
    case "number":
      return "Schema.Finite";
    case "choice":
      return choice;
    case "list":
      return "Schema.Array(Schema.NonEmptyString)";
    case "map":
      return "Schema.Record(Schema.String, Schema.String)";
    case "records":
      return `Schema.Record(Schema.String, Schema.Struct({ ${(field.fields ?? [])
        .map(
          (inner) =>
            `${typeKey(inner.key)}: Schema.optionalKey(${fieldCode({ key: inner.key, flag: inner.key, description: inner.description, type: inner.type, ...(inner.pattern ? { pattern: inner.pattern } : {}) }, "")})`,
        )
        .join(", ")} }))`;
    default:
      return "Schema.NonEmptyString";
  }
}

/** A field in a Struct: as it is when required, filled in when it has a default, else optional. */
function fieldEntry(field: ObjectField, code: string, required = field.required === true) {
  if (field.default !== undefined) {
    return `${code}.pipe(Schema.withDecodingDefaultKey(Effect.succeed(${JSON.stringify(field.default)} as const)))`;
  }
  return required ? code : `Schema.optionalKey(${code})`;
}

/**
 * Each business-object action's input, as a Schema and a type, from its
 * fields and rules in the IR: what the interfaces decode with and what the
 * handler takes. Plus every object's id Schema (a brand from the IR), the
 * object invariants, and what each handler named in the IR is given.
 */
export function emitInputs(document: Ir) {
  const idTypes = new Map((document.operations.ids ?? []).map((id) => [id.name, id.type]));
  const idImports = new Set<string>();
  // Each is a brand or PositiveId/TextId: checkObjectIds.
  const idOf = (object: BusinessObject) => {
    const name = object.id.schema;
    idImports.add(name);
    return name;
  };

  const invariantsByName = new Map(document.objects.flatMap((object) => Object.entries(object.invariants ?? {})));
  const blocks: Array<string> = [];
  const inputs: Array<{ key: string; name: string }> = [];
  const objectIds: Array<{ key: string; id: string }> = [];
  const handlerTypes = new Map<string, { ids: Set<string>; inputs: Set<string>; needs: string }>();
  // Deploy's handlers: a read and each generated output take the object's id.
  const deployIds = { reads: new Map<string, Set<string>>(), generated: new Map<string, Set<string>>() };
  const choiceFields = new Map<string, { where: string; fields: Map<string, ObjectField> }>();

  // One handler, one input: every action using it gives it the same fields (checkChoiceHandlers), so the first's are kept.
  const usesChoice = (where: string, handler: string, fields: ReadonlyArray<ObjectField>) => {
    if (!choiceFields.has(handler))
      choiceFields.set(handler, { where, fields: new Map(fields.map((field) => [field.key, field])) });
  };

  for (const object of document.objects) {
    const objectKey = object.path.join(".");
    const id = idOf(object);
    objectIds.push({ key: objectKey, id });
    const where = `objects["${object.path.join(" ")}"]`;
    if (object.id.choices && "handler" in object.id.choices) usesChoice(`${where}.id`, object.id.choices.handler, []);
    if (object.deploy) {
      const idType = `(typeof ${id})["Type"]`;
      for (const [kind, names] of [
        ["reads", [object.deploy.read]],
        ["generated", Object.values(object.deploy.generated ?? {})],
      ] as const) {
        for (const name of names) {
          const types = deployIds[kind].get(name) ?? new Set();
          types.add(idType);
          deployIds[kind].set(name, types);
        }
      }
    }
    for (const action of object.actions) {
      const name = `${pascalOf([...object.path, action.name])}Input`;
      const literals: Array<string> = [];
      const entries = action.fields.map((field) => {
        let choice = "";
        if (field.type === "choice") {
          choice = `${pascalOf([...object.path, action.name, field.key])}`;
          literals.push(
            `/** \`--${field.flag}\` of \`${[...object.path, action.name].join(" ")}\`. */\nexport const ${choice} = Schema.Literals(${JSON.stringify(field.values ?? [])});\nexport type ${choice} = typeof ${choice}.Type;`,
          );
        }
        return `  ${typeKey(field.key)}: ${fieldEntry(field, fieldCode(field, choice))},`;
      });
      const data = action.rules.flatMap((rule) =>
        "handler" in rule
          ? []
          : [
              rule.invariant && invariantsByName.has(rule.invariant)
                ? `invariants[${JSON.stringify(rule.invariant)}]`
                : JSON.stringify({ when: rule.when, message: rule.message }),
            ],
      );
      const struct = `Schema.Struct(${entries.length ? `{\n${entries.join("\n")}\n}` : "{}"})`;
      blocks.push(
        [
          ...literals,
          `/** \`${[...object.path, action.name].join(" ")}\`: ${action.summary.replace(/\.$/, "")}. */`,
          `export const ${name} = ${data.length ? `${struct}.pipe(Schema.check(rules(${data.join(", ")})))` : struct};`,
          `export type ${name} = typeof ${name}.Type;`,
        ].join("\n"),
      );
      inputs.push({ key: [...object.path, action.name].join("."), name });
      // The same for every action naming the handler: checkHandlerNeeds.
      const needs = (action.needs ?? []).join(",");
      const types = handlerTypes.get(action.handler) ?? { ids: new Set(), inputs: new Set(), needs };
      types.ids.add(action.target === "one" ? `(typeof ${id})["Type"]` : "undefined");
      types.inputs.add(name);
      handlerTypes.set(action.handler, types);
      for (const field of action.fields) {
        const choices = field.ask?.choices;
        if (choices && "handler" in choices) {
          usesChoice(
            `${where}.actions.${action.name}.${field.key}`,
            choices.handler,
            (choices.uses ?? []).map((key) => action.fields.find((each) => each.key === key) as ObjectField),
          );
        }
      }
    }
  }

  const choiceEntries = [...choiceFields].map(([handler, { fields }]) => {
    const entries = [...fields.values()].map(
      (field) =>
        `    ${typeKey(field.key)}: ${fieldEntry(field, field.type === "choice" ? `Schema.Literals(${JSON.stringify(field.values ?? [])})` : fieldCode(field, ""), false)},`,
    );
    return `  ${JSON.stringify(handler)}: Schema.Struct(${entries.length ? `{\n${entries.join("\n")}\n  }` : "{}"}),`;
  });

  return `// @generated by generator/generate.ts from the IR's business objects. Do not edit.
import { ${[...idImports].sort().join(", ")} } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import { LocalDirectory, LocalFileRef, LocalFiles, matching, rules } from "../kernel/input.ts";

/**
 * Rules a business object always holds, by name. Its model checks them
 * (\`Schema.check(rules(invariants[name]))\`), and so does the input of every
 * action that names one, so each is stated once, in the overlay.
 */
export const invariants = {
${[...invariantsByName].map(([name, invariant]) => `  ${JSON.stringify(name)}: ${JSON.stringify(invariant)},`).join("\n")}
} as const;

${blocks.join("\n\n")}

/** Every action's input Schema, by action (\`storage.zones.create\`). */
export const actionInputs = {
${inputs.map(({ key, name }) => `  ${JSON.stringify(key)}: ${name},`).join("\n")}
} as const;

/** Every object's id Schema, a brand from the IR, by object (\`storage.zones\`). */
export const objectIds = {
${objectIds.map(({ key, id }) => `  ${JSON.stringify(key)}: ${id},`).join("\n")}
} as const;

/** Whether each object's id is a whole number or a string (\`db_01…\`), for an interface's argument. */
export const objectIdTypes: Readonly<Record<string, "integer" | "string">> = {
${objectIds.map(({ key, id }) => `  ${JSON.stringify(key)}: ${JSON.stringify(idTypes.get(id) ?? (id === "TextId" ? "string" : "integer"))},`).join("\n")}
};

/** What each choices handler is given: the answers it \`uses\`, with their defaults. */
export const choiceInputs = {
${choiceEntries.join("\n")}
} as const;

/**
 * What each action handler is given: the id and input of every action that
 * names it, and what those actions need from the machine (\`needs\` in the
 * IR), which says which local ports it may reach. A handler registered with
 * other types, or reaching a port its actions don't need, doesn't compile.
 */
export interface ActionTypes {
${[...handlerTypes]
  .map(
    ([handler, types]) =>
      `  readonly ${JSON.stringify(handler)}: { readonly id: ${[...types.ids].join(" | ")}; readonly input: ${[...types.inputs].join(" | ")}; readonly needs: ${
        types.needs
          ? types.needs
              .split(",")
              .map((need) => JSON.stringify(need))
              .join(" | ")
          : "never"
      } };`,
  )
  .join("\n")}
}

/** What each deploy read handler is given: the id of the object it reads. */
export interface ReadTypes {
${[...deployIds.reads].map(([handler, ids]) => `  readonly ${JSON.stringify(handler)}: ${[...ids].join(" | ")};`).join("\n")}
}

/** What each generated-output handler is given: the id of the object it makes the output for. */
export interface GeneratedTypes {
${[...deployIds.generated].map(([handler, ids]) => `  readonly ${JSON.stringify(handler)}: ${[...ids].join(" | ")};`).join("\n")}
}

/** What each choices handler is given. */
export type ChoiceTypes = { readonly [K in keyof typeof choiceInputs]: (typeof choiceInputs)[K]["Type"] };
`;
}

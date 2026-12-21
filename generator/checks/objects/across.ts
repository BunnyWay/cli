/** Checks across every business object, overlay objects and settings groups alike. */
import type { BusinessObject, IdBrand, ObjectField } from "@bunny.net/ir";

/** No two business objects (overlay objects and settings groups) at one command path. */
export function checkObjectPaths(objects: ReadonlyArray<Pick<BusinessObject, "path">>): ReadonlyArray<string> {
  for (const object of objects) {
    const clash = objects.find((other) => other !== object && other.path.join(" ") === object.path.join(" "));
    if (clash) return [`objects: two business objects at "${object.path.join(" ")}"`];
  }
  return [];
}

/**
 * A section may serve several objects over the same thing (a storage zone's files read the zone `storage`
 * links), so an entry's id means one thing: they share the id Schema, and at most one deploys it.
 */
export function checkSharedSections(objects: ReadonlyArray<BusinessObject>): ReadonlyArray<string> {
  const taken = new Map<string, BusinessObject>();
  const problems: Array<string> = [];
  for (const object of objects) {
    if (!object.section) continue;
    const other = taken.get(object.section);
    if (other && other.id.schema !== object.id.schema) {
      problems.push(
        `objects: "${object.path.join(" ")}" and "${other.path.join(" ")}" both use section "${object.section}", ` +
          `but their ids differ (${object.id.schema}, ${other.id.schema})`,
      );
    } else if (other?.deploy && object.deploy) {
      problems.push(
        `objects: "${object.path.join(" ")}" and "${other.path.join(" ")}" both deploy "${object.section}"`,
      );
    }
    if (!other) taken.set(object.section, object);
  }
  return problems;
}

/** Each object's id Schema is an id brand from the IR, or PositiveId/TextId. */
export function checkObjectIds(
  objects: ReadonlyArray<BusinessObject>,
  brands: ReadonlyArray<Pick<IdBrand, "name">>,
): ReadonlyArray<string> {
  const names = new Set([...brands.map((brand) => brand.name), "PositiveId", "TextId"]);
  return objects.flatMap((object) =>
    names.has(object.id.schema)
      ? []
      : [
          `objects["${object.path.join(" ")}"].id.schema "${object.id.schema}" isn't an id brand from the IR or PositiveId/TextId`,
        ],
  );
}

/**
 * One choices handler, one input: every object id and action field naming a choices handler gives it
 * the same fields (what the field `uses`), ignoring their descriptions and questions.
 */
export function checkChoiceHandlers(objects: ReadonlyArray<BusinessObject>): ReadonlyArray<string> {
  const known = new Map<string, { where: string; fields: Map<string, ObjectField> }>();
  const problems: Array<string> = [];
  const uses = (where: string, handler: string, fields: ReadonlyArray<ObjectField>) => {
    const first = known.get(handler);
    const mine = new Map(fields.map((field) => [field.key, field]));
    if (!first) {
      known.set(handler, { where, fields: mine });
      return;
    }
    const same = (field: ObjectField) => {
      const { description: _, ask: __, ...rest } = field;
      return JSON.stringify(rest);
    };
    const keys = [...first.fields.keys()].sort().join(",");
    if (
      keys !== [...mine.keys()].sort().join(",") ||
      [...mine].some(([key, field]) => same(field) !== same(first.fields.get(key) as ObjectField))
    ) {
      problems.push(`${where} uses the choices handler "${handler}" with other fields than ${first.where}`);
    }
  };
  for (const object of objects) {
    const where = `objects["${object.path.join(" ")}"]`;
    if (object.id.choices && "handler" in object.id.choices) uses(`${where}.id`, object.id.choices.handler, []);
    for (const action of object.actions) {
      for (const field of action.fields) {
        const choices = field.ask?.choices;
        if (choices && "handler" in choices) {
          uses(
            `${where}.actions.${action.name}.${field.key}`,
            choices.handler,
            (choices.uses ?? []).map((key) => action.fields.find((each) => each.key === key) as ObjectField),
          );
        }
      }
    }
  }
  return problems;
}

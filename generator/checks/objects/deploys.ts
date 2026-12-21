/** Deploy blocks: what `bunny deploy` reads off each object, checked against its actions and each other. */
import type { BusinessObject, ObjectAction } from "@bunny.net/ir";

/**
 * Every object's `deploy` block, against its own actions and the other
 * blocks: sections and orders unique, actions of the right target that
 * return the document, every key feeding a field of create or update, links
 * naming a section and an output it has. Document paths are checked against
 * the document Schemas, which are code, in domain's objects.test.ts.
 */
export function checkDeploys(all: ReadonlyArray<BusinessObject>): ReadonlyArray<string> {
  const deployable = all.flatMap((object) => (object.deploy ? [{ object, deploy: object.deploy }] : []));
  const sections = new Map(deployable.map(({ deploy }) => [deploy.section, deploy]));
  const problems: Array<string> = [];
  for (const { object, deploy } of deployable) {
    const one = (): string | undefined => {
      const where = `objects["${object.path.join(" ")}"].deploy`;
      if (deployable.filter((other) => other.deploy.section === deploy.section).length > 1) {
        return `${where}: section "${deploy.section}" is declared twice`;
      }
      if (deployable.filter((other) => other.deploy.order === deploy.order).length > 1) {
        return `${where}: order ${deploy.order} is taken twice`;
      }
      if (!/^[a-z][a-z0-9-]*$/.test(deploy.section)) return `${where}: section "${deploy.section}" isn't a plain name`;
      const action = (
        name: string | undefined,
        target: "one" | "none",
        role: string,
      ): { found?: ObjectAction; problem?: string } => {
        if (name === undefined) return {};
        const found = object.actions.find((each) => each.name === name);
        if (!found) return { problem: `${where}.${role} names "${name}", which is not one of its actions` };
        if (found.target !== target)
          return { problem: `${where}.${role}: "${name}" must take ${target === "one" ? "an id" : "no id"}` };
        if (found.readOnly) return { problem: `${where}.${role}: "${name}" only reads` };
        if (found.output !== deploy.document) {
          return {
            problem: `${where}.${role}: "${name}" returns ${found.output}, not the document ${deploy.document}`,
          };
        }
        return { found };
      };
      const created = action(deploy.create, "none", "create");
      if (created.problem) return created.problem;
      const updated = action(deploy.update, "one", "update");
      if (updated.problem) return updated.problem;
      const create = created.found as ObjectAction;
      const update = updated.found;
      const name = create.fields.find((field) => field.key === deploy.name);
      if (name?.type !== "string") return `${where}.name: "${deploy.name}" isn't a string field of create`;
      for (const output of ["id", "name"]) {
        if (!(output in deploy.outputs)) return `${where}.outputs has no "${output}"`;
      }
      for (const output of Object.keys(deploy.generated ?? {})) {
        if (output in deploy.outputs) return `${where}.generated.${output} is also an output`;
      }
      const keys = new Set<string>();
      for (const field of deploy.fields) {
        const at = `${where}.fields.${field.key}`;
        if (keys.has(field.key)) return `${at} is declared twice`;
        keys.add(field.key);
        if (["id", "name"].includes(field.key.split(".")[0] as string))
          return `${at}: id and name are bunny.jsonc's own`;
        const fed = [create, update].flatMap((each) => each?.fields.find((other) => other.key === field.input) ?? []);
        const [first] = fed;
        if (!first) return `${at}: "${field.input}" is not a field of create or update`;
        if (fed.some((other) => other.type !== first.type || other.local !== first.local)) {
          return `${at}: "${field.input}" is typed differently in create and update`;
        }
        if (field.merge && first.type !== "list") return `${at}: merge is for lists`;
        if ((field.entries || field.secret) && first.type !== "map") return `${at}: entries and secret are for maps`;
        if (field.records && first.type !== "records") return `${at}: records is for a records field`;
        if (first.type === "records" && !field.records)
          return `${at}: a records field says its rows' name (records.key)`;
        if (field.late && !(first.type === "list" || first.type === "map" || first.type === "records"))
          return `${at}: only lists, maps and records can be late`;
        if (field.late && !update?.fields.some((other) => other.key === field.input)) {
          return `${at}: a late field is sent with update, which doesn't take "${field.input}"`;
        }
        if (field.oneOf !== undefined && !field.key.startsWith(`${field.oneOf}.`)) {
          return `${at}: oneOf "${field.oneOf}" only groups dotted keys under it (${field.oneOf}.<option>)`;
        }
        if (field.link) {
          const target = sections.get(field.link.section);
          if (!target) return `${at} links to section "${field.link.section}", which no object deploys`;
          if (!(field.link.output in target.outputs)) {
            return `${at} links to ${field.link.section}'s "${field.link.output}", which isn't one of its outputs`;
          }
        }
      }
      return undefined;
    };
    const problem = one();
    if (problem) problems.push(problem);
  }
  return problems;
}

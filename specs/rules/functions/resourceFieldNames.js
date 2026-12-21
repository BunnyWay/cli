/**
 * One resource, one set of field names.
 *
 * For every collection path with a create (`POST /things`) and an item path
 * with an update (`POST|PUT|PATCH /things/{id}`), compares the create body,
 * the update body and the read model (`GET /things/{id}`). A field that only
 * one of them has, while another has a near-identical name for it, is
 * almost always the same concept under two names:
 * `ReplicationRegions` (create, read) vs `ReplicationZones` (update).
 *
 * Near-identical: same name ignoring case, or the same first word and the
 * same JSON type (`Replication*` arrays).
 */

const JSON_TYPES = ["post", "put", "patch"];

const bodyOf = (operation) => operation?.requestBody?.content?.["application/json"]?.schema;
const responseOf = (operation) => {
  const ok = operation?.responses?.["200"] ?? operation?.responses?.["201"];
  return ok?.content?.["application/json"]?.schema;
};
const propertiesOf = (schema) => {
  if (!schema || typeof schema !== "object") return {};
  if (schema.properties) return schema.properties;
  for (const key of ["allOf", "oneOf", "anyOf"]) {
    if (Array.isArray(schema[key])) {
      return Object.assign({}, ...schema[key].map(propertiesOf));
    }
  }
  return {};
};
const firstWord = (name) => name.match(/^[A-Z]?[a-z0-9]+|^[A-Z]+(?=[A-Z][a-z]|$)/)?.[0] ?? name;
const typeOf = (schema) => schema?.type ?? (schema?.oneOf || schema?.allOf || schema?.$ref ? "ref" : "unknown");

const nearMiss = (name, schema, others) =>
  Object.entries(others).find(
    ([other, otherSchema]) =>
      other !== name &&
      (other.toLowerCase() === name.toLowerCase() ||
        (firstWord(other) === firstWord(name) &&
          firstWord(name).length >= 4 &&
          typeOf(otherSchema) === typeOf(schema) &&
          typeOf(schema) === "array")),
  )?.[0];

export default (paths) => {
  if (!paths || typeof paths !== "object") return [];
  const results = [];
  for (const [path, item] of Object.entries(paths)) {
    if (/\}$/.test(path)) continue;
    const create = item?.post;
    if (!bodyOf(create)) continue;
    const itemPath = Object.keys(paths).find((candidate) => new RegExp(`^${escapeRegExp(path)}/\\{[^}/]+\\}$`).test(candidate));
    if (!itemPath) continue;
    const itemOps = paths[itemPath];
    const updateMethod = JSON_TYPES.find((method) => bodyOf(itemOps?.[method]));
    if (!updateMethod) continue;

    const createProps = propertiesOf(bodyOf(create));
    const updateProps = propertiesOf(bodyOf(itemOps[updateMethod]));
    const readProps = propertiesOf(responseOf(itemOps.get));
    const elsewhere = { ...readProps, ...createProps };
    const reported = new Set();

    const check = (props, side, others, otherSide, at) => {
      for (const [name, schema] of Object.entries(props)) {
        if (name in others) continue;
        const match = nearMiss(name, schema, others);
        if (!match || reported.has([name, match].sort().join("|"))) continue;
        reported.add([name, match].sort().join("|"));
        results.push({
          message: `${side} calls it "${name}" but ${otherSide} calls it "${match}" (${path}). Use one name for one field.`,
          path: at.concat([name]),
        });
      }
    };
    const updateAt = ["paths", itemPath, updateMethod, "requestBody", "content", "application/json", "schema", "properties"];
    const createAt = ["paths", path, "post", "requestBody", "content", "application/json", "schema", "properties"];
    check(updateProps, "update", elsewhere, Object.keys(readProps).length ? "create/read" : "create", updateAt);
    check(createProps, "create", { ...updateProps, ...readProps }, "update/read", createAt);
  }
  return results;
};

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

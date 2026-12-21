/**
 * Two fields of one schema with the same description: one of them was
 * copied and not edited. `ReplicationRegions` says "The code of the main
 * storage zone region", which is `Region`'s description.
 *
 * Parenthesised asides ("(Possible values: ...)") and case are ignored, so
 * near-copies count too. Very short descriptions are skipped.
 */
const normalise = (text) =>
  text
    .replace(/\([^)]*\)/g, "")
    .replace(/[^a-z0-9 ]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export default (schema, _options, context) => {
  const properties = schema?.properties;
  if (!properties || typeof properties !== "object") return [];
  const seen = new Map();
  const results = [];
  for (const [name, property] of Object.entries(properties)) {
    if (typeof property?.description !== "string") continue;
    const key = normalise(property.description);
    // Enum value lists ("0 = Plain\n1 = JSON") are legitimately shared by two fields of one type.
    if (key.split(" ").length < 4 || /^\s*\d+\s*=/.test(property.description)) continue;
    const first = seen.get(key);
    if (first) {
      results.push({
        message: `"${name}" has the same description as "${first}": "${property.description.split("\n")[0]}"`,
        path: [...context.path, "properties", name, "description"],
      });
    } else {
      seen.set(key, name);
    }
  }
  return results;
};

/**
 * An optional reference to another object (`CurrentReleaseId`) that is an
 * integer and not nullable has no way to say "none", so servers invent one:
 * `-1` or `0`. Clients then treat the sentinel as an id. Declare
 * `nullable: true` (and send null), or `minimum: 1` and `required` if it is
 * always set.
 */
export default (schema, _options, context) => {
  const properties = schema?.properties;
  if (!properties || typeof properties !== "object") return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const results = [];
  for (const [name, property] of Object.entries(properties)) {
    if (!/.Id$/.test(name) || required.has(name)) continue;
    if (property?.type !== "integer" || property.nullable === true || typeof property.minimum === "number") continue;
    results.push({
      message: `${name} is an optional integer reference that can't be null: say how "none" is sent (nullable: true, not -1 or 0).`,
      path: [...context.path, "properties", name],
    });
  }
  return results;
};

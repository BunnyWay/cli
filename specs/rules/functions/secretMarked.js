/**
 * A field holding a credential (or other content nobody wants in a log) must
 * say so: `writeOnly: true` when it is only ever sent, `format: password`
 * when it is also returned, or `x-sensitive: true`. Generators use the mark
 * to mask values in output, traces and agent results instead of keeping a
 * hand-written list.
 */
export default (property, _options, context) => {
  const name = context.path[context.path.length - 1];
  const siblings = context.document.data?.components?.schemas?.[context.path[2]]?.properties ?? {};
  // A `Key` next to a `Value` is a key/value pair (tags), not a credential.
  if (name === "Key" && "Value" in siblings) return [];
  if (!property || typeof property !== "object") return [];
  if (property.type && property.type !== "string") return [];
  if (property.writeOnly === true || property.format === "password" || property["x-sensitive"] === true) return [];
  return [{ message: "Secret-looking field: mark it writeOnly, format: password or x-sensitive." }];
};

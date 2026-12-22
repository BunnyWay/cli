/**
 * `format: date-time` means RFC 3339, which requires an offset, but the
 * specs' frameworks happily emit "2024-05-01T10:00:00". The spec can't prove
 * what the server sends, so ask it to say: an example with `Z` or an offset,
 * or a description that names the zone (UTC). Contract tests check the wire.
 */
const OFFSET = /(Z|[+-]\d\d:?\d\d)$/;

export default (schema) => {
  if (schema?.format !== "date-time") return [];
  const examples = [schema.example, ...(Array.isArray(schema.examples) ? schema.examples : [])].filter(
    (value) => typeof value === "string",
  );
  if (examples.some((value) => OFFSET.test(value))) return [];
  if (typeof schema.description === "string" && /\bUTC\b|offset|time ?zone/i.test(schema.description)) return [];
  return [{ message: "date-time without a stated zone: add an example ending in Z (or an offset), and send one." }];
};

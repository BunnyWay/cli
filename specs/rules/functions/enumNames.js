/**
 * Integer enums need a name per value, or every consumer shows `3` and
 * guesses. The specs use `x-enumNames` (NSwag); `x-enum-varnames` is accepted
 * too. The list must be as long as `enum`.
 */
export default (schema) => {
  if (!Array.isArray(schema?.enum) || schema.type === "string" || schema.type === "boolean") return [];
  const names = schema["x-enumNames"] ?? schema["x-enum-varnames"];
  if (!Array.isArray(names)) {
    return [{ message: `Enum ${JSON.stringify(schema.enum)} has no x-enumNames.` }];
  }
  if (names.length !== schema.enum.length) {
    return [{ message: `x-enumNames has ${names.length} names for ${schema.enum.length} values.` }];
  }
  return [];
};

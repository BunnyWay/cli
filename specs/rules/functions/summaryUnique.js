/**
 * The generator names commands `<tag> <summary>`, so two operations with
 * the same summary under one tag become the same command and generation
 * fails. Catch it in the team's CI instead.
 */
const METHODS = ["get", "post", "put", "patch", "delete"];
const kebab = (value) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();

export default (paths) => {
  if (!paths || typeof paths !== "object") return [];
  const seen = new Map();
  const results = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = item?.[method];
      if (!operation?.summary) continue;
      const key = `${operation.tags?.[0] ?? "Other"} ${kebab(operation.summary)}`;
      const first = seen.get(key);
      if (first) {
        results.push({
          message: `Summary "${operation.summary}" is already used by ${first} under the same tag.`,
          path: ["paths", path, method, "summary"],
        });
      } else {
        seen.set(key, operation.operationId ?? `${method} ${path}`);
      }
    }
  }
  return results;
};

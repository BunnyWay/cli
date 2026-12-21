/**
 * Parameters of one operation must stay distinct once they become flags.
 * `type` and `Type` on the same operation both become `--type`, so the CLI
 * has to rename one by hand. Compares names case-insensitively, ignoring
 * separators, the way the generator derives flag names.
 */
const METHODS = ["get", "post", "put", "patch", "delete"];
const flatten = (name) => name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

export default (paths) => {
  if (!paths || typeof paths !== "object") return [];
  const results = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = item?.[method];
      if (!operation) continue;
      const params = [...(item.parameters ?? []), ...(operation.parameters ?? [])].filter(
        (param) => param && typeof param.name === "string",
      );
      const seen = new Map();
      params.forEach((param) => {
        const key = flatten(param.name);
        const first = seen.get(key);
        if (first !== undefined && first !== param.name) {
          results.push({
            message: `Parameter "${param.name}" differs from "${first}" only in case or separators; both become the same CLI flag.`,
            path: ["paths", path, method, "parameters"],
          });
        } else {
          seen.set(key, param.name);
        }
      });
    }
  }
  return results;
};

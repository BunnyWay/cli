/**
 * A success response that carries data must say what the data is.
 *
 * - GET 200 without content: the CLI has nothing to type or show (error).
 * - 201 Created without content: the created resource is the useful part,
 *   and the API usually sends it anyway (`POST /pullzone`) (error).
 * - Any other 200 without content: declare the body, or answer 204 if
 *   nothing comes back. Option `{ mode: "loose" }` reports only this case.
 */
const METHODS = ["get", "post", "put", "patch", "delete"];

export default (paths, options) => {
  if (!paths || typeof paths !== "object") return [];
  const results = [];
  const loose = options?.mode === "loose";
  for (const [path, item] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = item?.[method];
      if (!operation?.responses) continue;
      for (const [status, response] of Object.entries(operation.responses)) {
        if (!/^2\d\d$/.test(status) || status === "204") continue;
        if (response?.content && Object.keys(response.content).length > 0) continue;
        const strict = (method === "get" && status === "200") || status === "201";
        if (strict === loose) continue;
        results.push({
          message: strict
            ? `${status} declares no body. Declare the schema the API returns.`
            : `${status} declares no body. Declare it, or answer 204 if nothing comes back.`,
          path: ["paths", path, method, "responses", status],
        });
      }
    }
  }
  return results;
};

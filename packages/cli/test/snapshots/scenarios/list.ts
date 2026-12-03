import { fault, spawned } from "./helpers.ts";

export const listScenarios = [
  spawned(
    "list/text",
    "scripts list",
    "The table: one page of scripts of the two creatable kinds, sorted by name; the DNS script is absent.",
  ),
  spawned(
    "list/json",
    "scripts list --output json",
    "The document (D1): the scripts sorted by name, without the deployment key.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "list/alias-ls",
    "scripts ls --output json",
    "The `ls` alias sends the same request.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "list/table-format",
    "scripts list --output table",
    "The `table` format.",
  ),
  spawned("list/csv-format", "scripts list --output csv", "The `csv` format."),
  spawned(
    "list/markdown-format",
    "scripts list --output markdown",
    "The `markdown` format.",
  ),
  spawned(
    "list/empty",
    "scripts list",
    "No scripts: an info line on stderr, nothing on stdout, exit 0.",
    { api: (fake) => fake.state.scripts.clear() },
  ),
  spawned(
    "list/empty-json",
    "scripts list --output json",
    "No scripts under JSON: an empty array.",
    { api: (fake) => fake.state.scripts.clear() },
  ),
  spawned(
    "list/logged-out",
    "scripts list",
    "Login is checked first: no request is sent.",
    { auth: "none" },
  ),
  spawned(
    "list/logged-out-json",
    "scripts list --output json",
    "The JSON error document of a missing login, with its hint.",
    { auth: "none" },
  ),
  spawned(
    "list/rejected-key-json",
    "scripts list --output json --api-key not-a-known-key",
    "A 401 keeps `status` in the JSON error document and gets the credential hint naming the flag.",
    { auth: "none" },
  ),
  spawned(
    "list/rejected-key-text",
    "scripts list --api-key not-a-known-key",
    "A 401 in text mode: the rewritten message and the credential hint.",
    { auth: "none" },
  ),
  spawned(
    "list/forbidden-json",
    "scripts list --output json",
    "A 403 keeps the API's wording, gets the credential hint and `status: 403`.",
    { api: fault({ method: "GET", path: "/compute/script", status: 403 }) },
  ),
  spawned(
    "list/html-on-200-json",
    "scripts list --output json",
    "A proxy's page on a 200 is an error quoting the start of the body, with `status: 200`.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 200,
        body: "<html><body>captive portal</body></html>",
        contentType: "text/html",
      }),
    },
  ),
  spawned(
    "list/html-on-200-text",
    "scripts list",
    "The same proxy page in text mode.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 200,
        body: "<html><body>captive portal</body></html>",
        contentType: "text/html",
      }),
    },
  ),
  spawned(
    "list/server-error-json",
    "scripts list --output json",
    "An empty 500 gets the default message and `status: 500`.",
    { api: fault({ method: "GET", path: "/compute/script", status: 500 }) },
  ),
  spawned(
    "list/bad-request-json",
    "scripts list --output json",
    "A 400 carrying a message and a field prints both, with `status: 400`.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 400,
        body: {
          ErrorKey: "x.invalid",
          Field: "Type",
          Message: "Invalid type.",
        },
      }),
    },
  ),
  spawned(
    "list/problem-details-json",
    "scripts list --output json",
    "An RFC 7807 error body prints its detail and `validationErrors`.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 422,
        contentType: "application/problem+json",
        body: {
          title: "Validation failed",
          status: 422,
          detail: "The request is invalid.",
          errors: [{ field: "type", message: "must be 1 or 2" }],
        },
      }),
    },
  ),
  spawned(
    "list/problem-details-text",
    "scripts list",
    "The same RFC 7807 body in text mode lists each validation error.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 422,
        contentType: "application/problem+json",
        body: {
          title: "Validation failed",
          status: 422,
          detail: "The request is invalid.",
          errors: [{ field: "type", message: "must be 1 or 2" }],
        },
      }),
    },
  ),
  spawned(
    "list/malformed-json-on-200",
    "scripts list",
    "A body that is not the JSON it claims to be: an error that quotes none of it, exit 1 (D19). Before the move it was an unexpected error, exit 2.",
    {
      declared: ["D19"],
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 200,
        body: "{ not json",
        contentType: "application/json",
      }),
    },
  ),
];

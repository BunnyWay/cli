/**
 * The routes a recording can be tied to. A recorded path is replaced by its
 * template, so no id from the account reaches a fixture.
 *
 * The list mirrors the fake's routes; `conformance.test.ts` fails when the
 * fake lists a route this table does not know.
 */

const SEGMENT = "[^/]+";

/** Method and template, in the spelling the fake's `FROM_SPEC` uses. */
export const ROUTES: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/compute/script"],
  ["POST", "/compute/script"],
  ["GET", "/compute/script/{id}"],
  ["DELETE", "/compute/script/{id}"],
  ["POST", "/compute/script/{id}/code"],
  ["POST", "/compute/script/{id}/publish"],
  ["POST", "/compute/script/{id}/publish/{uuid}"],
  ["GET", "/compute/script/{id}/releases"],
  ["GET", "/compute/script/{id}/statistics"],
  ["GET", "/compute/script/{id}/secrets"],
  ["PUT", "/compute/script/{id}/variables"],
  ["PUT", "/compute/script/{id}/secrets"],
  ["DELETE", "/compute/script/{id}/variables/{variableId}"],
  ["DELETE", "/compute/script/{id}/secrets/{secretId}"],
  // Before `/pullzone/{id}`: the literal segment wins.
  ["GET", "/pullzone/loadFreeCertificate"],
  ["GET", "/pullzone/{id}"],
  ["POST", "/pullzone/{id}/addHostname"],
  ["DELETE", "/pullzone/{id}/removeHostname"],
  ["POST", "/pullzone/{id}/setForceSSL"],
  ["GET", "/dnszone"],
  // Written from the generated client: no session records the storage-zone routes.
  ["GET", "/storagezone"],
  ["POST", "/storagezone"],
  ["GET", "/storagezone/{id}"],
  // Written from the generated client: no session records the pull-zone routes of a deploy with assets.
  ["GET", "/pullzone"],
  ["POST", "/pullzone"],
  ["POST", "/pullzone/{id}"],
  ["POST", "/pullzone/{id}/edgerules/addOrUpdate"],
  // Typed by hand: the spec does not have the route, and no session records it.
  ["GET", "/user"],
];

const COMPILED = ROUTES.map(([method, template]) => {
  const pattern = template
    .split("/")
    .map((part) => (part.startsWith("{") ? `(${SEGMENT})` : part))
    .join("/");
  return { method, template, pattern: new RegExp(`^${pattern}$`) };
});

export interface RouteMatch {
  /** `GET /compute/script/{id}`. */
  route: string;
  template: string;
  /** The values the template's placeholders stood for. */
  params: string[];
}

export function routeName(method: string, template: string): string {
  return `${method} ${template}`;
}

export const ROUTE_NAMES: ReadonlyArray<string> = ROUTES.map(
  ([method, template]) => routeName(method, template),
);

/** The route a request belongs to, or null: the sanitiser refuses an unknown path. */
export function matchRoute(method: string, path: string): RouteMatch | null {
  for (const candidate of COMPILED) {
    if (candidate.method !== method) continue;
    // A fixture path is already a template.
    if (candidate.template === path) {
      return {
        route: routeName(method, candidate.template),
        template: candidate.template,
        params: [],
      };
    }
    const match = candidate.pattern.exec(path);
    if (match) {
      return {
        route: routeName(method, candidate.template),
        template: candidate.template,
        params: match.slice(1),
      };
    }
  }
  return null;
}

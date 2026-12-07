/**
 * A stateful fake of the bunny.net routes `bunny scripts` calls: the Compute
 * script routes, the Core pull-zone hostname routes, `GET /dnszone`, the
 * Core storage-zone routes (the list, the read and the add), the Core
 * pull-zone routes of a deploy with assets (the list, the add, the update
 * and the edge rule's add or update), and `GET /user`.
 *
 * It is a plain `(Request) => Promise<Response>`, so it mounts on an
 * in-memory client or on `Bun.serve` unchanged. It reads request bodies and
 * stores what is written: a write is visible to the next read.
 *
 * Its routes are of two kinds, and every route but one is in exactly one.
 *
 * **Tied to a recording.** The script and pull-zone hostname routes and
 * `GET /dnszone` answer as the API was recorded to answer (the script
 * session, on staging on 2026-11-18 and on production on 2026-11-23; the
 * creation of a script with a pull zone, on staging and production on
 * 2026-11-24; the pull-zone session, on staging and production on
 * 2026-11-25, without a certificate). A tied route still holds answers no
 * session asked for, written by inference: a write to a pull zone that is
 * not there, the removal of a system hostname, a hostname held by another
 * zone, any malformed name but the one recorded, a rejected key on the DNS
 * route, a DNS zone search that finds a zone (only searches that found
 * none are recorded), and everything a certificate changes.
 *
 * **Written from the generated client**, and listed in `FROM_SPEC`: the
 * three storage-zone routes, and four pull-zone routes (`GET /pullzone`,
 * `POST /pullzone`, `POST /pullzone/{id}` and
 * `POST /pullzone/{id}/edgerules/addOrUpdate`). No session records them
 * and none is planned (the owner's ruling, 2026-12-03: the wire comes from
 * the generated core client). Their success answers are the generated
 * schemas' encoded types, which `spec.test.ts` decodes; the two pull-zone
 * writes the spec types empty answer 201 with no body. The spec types no
 * error body for any of them, so what they refuse, and what they answer
 * for a zone marked deleted, is inference: each such answer is a line of
 * `ZONE_INFERENCES`, held by a test of its own. A read of a storage zone's
 * id that is not there answers the 404 the spec declares, with no body.
 * The two storage-zone reads were served before the add was, for the
 * snapshots of commands outside `bunny scripts`, which still read them.
 *
 * A pull zone keeps its `OriginType` beside its `StorageZoneId`, and its
 * edge rules, once one of the four routes has written them: a seeded zone
 * and a zone a script's creation makes state none of the three, so
 * `GET /pullzone/{id}`, which a recording ties, answers for them what it
 * answered before.
 *
 * **Typed by hand**, listed in `FROM_SPEC` beside them and in
 * `HAND_TYPED`: `GET /user`. The spec does not have the route and no
 * session records it, so its answer is the fake's own wire type
 * (`WireUser`), with the one field the kit's hand-declared operation
 * reads. What holds the route to that operation is a test that sends the
 * kit's live `Account` through it (`over-fake.test.ts`). A key the fake
 * does not accept is answered as on any route the fake has no recorded
 * 401 for.
 *
 * One route is in no list: `DELETE /pullzone/{id}`, which no command sends
 * and no session records; the recorder's cleanup of its creation session
 * is its only caller.
 *
 * A storage zone the fake creates is given to the fake storage host too,
 * when the fake was made with that host's store (`storage`): the zone is
 * then there under its name, with its password and no file, as a zone the
 * API has just created is on a storage host.
 */
import {
  CreateEdgeScriptEndpointAddScriptResponseStatus201,
  EdgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpointResponseStatus200,
  GetEdgeScriptByIdEndpointGetEdgeScriptByIdResponseStatus200,
  GetEdgeScriptReleaseEndpointGetReleasesResponseStatus200,
  ListEdgeScriptSecretsEndpointListEdgeScriptSecretsResponseStatus200,
  ListEdgeScriptsEndpointListEdgeScriptsByAccountResponseStatus200,
  UpsertEdgeScriptSecretEndpointUpsertEdgeScriptSecretResponseStatus200,
  UpsertEdgeScriptVariableEndpointUpsertEdgeScriptVariableResponseStatus200,
} from "@bunny.net/api-client-effect-compute";
import {
  DnsZonePublicIndexResponseStatus200,
  EdgeRuleV2Model,
  PullZoneOriginType,
  PullZonePublicIndexAllResponseStatus200,
  PullZonePublicIndexResponseStatus200,
  PullZonePublicUpdatePullZoneResponseStatus200,
  StorageZonePublicAddResponseStatus201,
  StorageZonePublicIndexAllResponseStatus200,
  StorageZonePublicIndexResponseStatus200,
} from "@bunny.net/api-client-effect-core";
import { Schema } from "effect";
import {
  DEFAULT_CODE,
  type FakePullZone,
  type FakeScript,
  type FakeState,
  type FakeStorageZone,
  seedState,
  type WireHostname,
  type WireScript,
  type WireStatistics,
  zonePasswordOf,
} from "./seed.ts";
import { emptyZone, type FakeStorageState } from "./storage.ts";
import type { WireEdgeRule, WireUser } from "./wire.ts";

export interface LoggedRequest {
  method: string;
  path: string;
  /** Sorted by key, then value. */
  query: Array<[string, string]>;
  /** Parsed JSON when the body is JSON, the raw text otherwise, undefined when empty. */
  body: unknown;
  accessKey: string | null;
  userAgent: string | null;
  status: number;
  /** False when no route matched: a scenario that reaches this is wrong. */
  handled: boolean;
}

export interface Fault {
  method: string;
  /** Exact path, or a pattern. */
  path: string | RegExp;
  status: number;
  /** A string is sent as is; anything else as JSON. */
  body?: unknown;
  contentType?: string;
  /** How many matching requests to answer; all of them when omitted. */
  times?: number;
  /** Skip this many matching requests first. */
  after?: number;
}

export interface FakeApi {
  state: FakeState;
  log: LoggedRequest[];
  faults: Fault[];
  /** Keys the fake accepts; anything else is answered 401 with the API's error body. */
  validKeys: Set<string>;
  handle: (request: Request) => Promise<Response>;
}

/**
 * Replies not tied to a recording, by route: written from the generated
 * client, or by hand where it has no operation (`HAND_TYPED`). The
 * conformance test fails while a route a fixture ties is still here.
 *
 * A route taken off without a recording fails three tests: the list held
 * by name in `fake-api.test.ts` (the test whose name starts "the routes
 * no recording ties are"), "every route is reached" in `spec.test.ts`,
 * and the sessions test of the CLI's `conformance.test.ts`. So a route
 * that is recorded leaves this list together with its name in
 * `fake-api.test.ts` and with the length `conformance.test.ts` pins,
 * which move in the same change.
 */
export const FROM_SPEC: ReadonlyArray<string> = [
  "GET /storagezone",
  "POST /storagezone",
  "GET /storagezone/{id}",
  "GET /pullzone",
  "POST /pullzone",
  "POST /pullzone/{id}",
  "POST /pullzone/{id}/edgerules/addOrUpdate",
  "GET /user",
];

/**
 * The routes of `FROM_SPEC` whose answer no generated schema describes:
 * the spec does not have them. Each answer is a wire type declared in
 * `wire.ts`, and `spec.test.ts`, which decodes every other success answer
 * with its schema, holds these to their keys instead.
 */
export const HAND_TYPED: ReadonlyArray<string> = ["GET /user"];

/**
 * What the storage-zone routes and the four pull-zone routes of
 * `FROM_SPEC` answer that neither a recording nor the spec says: nothing
 * was recorded for them, and the spec types no error body. Each line is an
 * assumption the adapters, the in-memory ports and their tests share with
 * this file; `fake-api.test.ts` holds one test to each line, and fails
 * when a line is added or dropped without one.
 *
 * The error keys are invented, but for `pullZone.not_found`, which is the
 * key recorded on a pull-zone read and reused here for the writes. The
 * invented ones are in lower case, as the keys of the fake's newer answers
 * are (`pullzone.hostname_not_found`), and no code reads them: a refusal
 * is told by its status.
 */
export const ZONE_INFERENCES = [
  "a key the fake does not accept answers 401 on the three routes, with the body recorded on a pull-zone read",
  "GET /storagezone lists a zone marked deleted, with Deleted: true",
  "GET /storagezone/{id} of a zone marked deleted answers 200 with Deleted: true",
  "POST /storagezone with a name in use answers 400 with the error key storagezone.name_taken",
  "POST /storagezone without a name or a region answers 400 with the error key storagezone.invalid",
  "a key the fake does not accept answers 401 on the four pull-zone routes, with the body recorded on a pull-zone read",
  "POST /pullzone with a name in use answers 400 with the error key pullzone.name_taken; whether the API refuses such a name is asked of the owner's first real deploy, in the checklist's section on a second pull zone of the same name",
  "POST /pullzone and POST /pullzone/{id} with a storage zone id that is not there answer 400 with the error key pullzone.storagezone_not_found",
  "POST /pullzone without a name, and a rule that is not one the spec describes, answer 400 with the error key pullzone.invalid",
  "POST /pullzone/{id} and the rule add on a zone that is not there answer 404 with the recorded key pullZone.not_found",
  "a rule update with a Guid the zone does not have answers 404 with the error key pullzone.edgerule_not_found",
  "an update of a rule marked read-only answers 400 with the error key pullzone.edgerule_readonly",
  "the 201 of POST /pullzone and of the rule add carry no body; a fault sends one",
  "a storage zone answers with the pull zones that serve from it: one repointed to another storage zone leaves the first one's list and joins the second's",
] as const;

/** Unrecorded: the page size the API uses when none is asked for. */
export const DEFAULT_PER_PAGE = 1000;

/** The fake's clock. Nothing in it moves. */
const TODAY = "2026-03-05";
const NOW = `${TODAY}T12:00:00`;
/** A read sends a date with no zone and no fraction; the answer to a create carries seven digits. */
const NOW_WITH_FRACTION = `${NOW}.1234567`;

const JSON_TYPE = "application/json; charset=utf-8";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": JSON_TYPE },
  });
}

const SPEC = new WeakMap<Response, Schema.Schema.AnyNoContext>();

/** The generated schema an answer was written against, when it was: `spec.test.ts` decodes each such answer with it. */
export function specOf(
  response: Response,
): Schema.Schema.AnyNoContext | undefined {
  return SPEC.get(response);
}

/**
 * A success answer with a body. Its body is typed by the generated
 * client's schema for that operation and status: a value of the wrong kind
 * does not compile, nor does a key spelt wrong or unknown in a literal
 * written in the call. A key that arrives through a variable or a nested
 * value compiles, and `spec.test.ts` catches it by refusing unknown keys. A key left out is caught by neither,
 * since the spec makes every key optional: the tests of each answer in
 * `fake-api.test.ts` hold that. The status is not tied to the schema either.
 */
function answer<S extends Schema.Schema.AnyNoContext>(
  schema: S,
  status: number,
  body: Schema.Schema.Encoded<S>,
): Response {
  const response = json(status, body);
  SPEC.set(response, schema);
  return response;
}

function empty(status: number): Response {
  return new Response(null, { status });
}

/** The error body Core and Compute send with a 400. */
function refusal(errorKey: string, field: string, message: string): Response {
  return json(400, { ErrorKey: errorKey, Field: field, Message: message });
}

/** What Compute answers for a script, a variable or a secret that is not there. */
function notFound(what: string): Response {
  return json(404, {
    ErrorKey: "edgeScript.not_found",
    Field: "EdgeScript",
    Message: `The requested ${what} was not found`,
  });
}

/** What Core answers to a key it does not know, as recorded on a pull-zone read: one sentence, no code. */
function coreUnauthenticated(): Response {
  return json(401, {
    Message: "Authorization has been denied for this request.",
  });
}

/** What Core answers for a pull zone that is not there, as recorded on a read. The writes to a missing zone are not recorded and answer the same here. */
function zoneNotFound(): Response {
  return json(404, {
    ErrorKey: "pullZone.not_found",
    Field: "PullZone",
    Message: "The requested Pull Zone was not found",
  });
}

/** Recorded for a second remove, for Force SSL on a name the zone does not hold, and (with 404) for a certificate request on a name on no zone. */
function hostnameNotFound(status: 400 | 404, field: string): Response {
  return json(status, {
    ErrorKey: "pullzone.hostname_not_found",
    Field: field,
    Message: "The requested hostname was not found",
  });
}

function unauthenticated(): Response {
  return json(401, {
    ErrorKey: "authentication.failed",
    Field: null,
    Message: "Authentication is required.",
  });
}

function page<T>(items: T[], url: URL) {
  const pageNumber = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const perPage = Math.max(
    1,
    Number(url.searchParams.get("perPage") ?? DEFAULT_PER_PAGE),
  );
  const start = (pageNumber - 1) * perPage;
  const slice = items.slice(start, start + perPage);
  return {
    Items: slice,
    CurrentPage: pageNumber,
    TotalItems: items.length,
    HasMoreItems: start + perPage < items.length,
  };
}

/** Hostnames are compared without regard to case. Variable and secret names are not. */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The release listing as recorded: the whole history from the asked page on,
 * whatever `perPage` says, and never a word of more. The offset without
 * `perPage` is not recorded.
 */
function releaseListing(entry: FakeScript, url: URL, paged: boolean) {
  if (paged) return page(entry.releases, url);
  const pageNumber = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const perPage = Math.max(
    1,
    Number(url.searchParams.get("perPage") ?? DEFAULT_PER_PAGE),
  );
  return {
    Items: entry.releases.slice((pageNumber - 1) * perPage),
    CurrentPage: pageNumber,
    TotalItems: entry.releases.length,
    HasMoreItems: false,
  };
}

function dayOf(text: string | null, fallback: Date): Date {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(text ?? "")?.[0];
  return day ? new Date(`${day}T00:00:00Z`) : fallback;
}

/**
 * What the API sends for a script with no traffic: a zero for each day, or
 * each hour, of the window in the two charts of totals, and no average. The
 * window runs from the day of `dateFrom` to the end of the day of `dateTo`,
 * and without them from a month ago to today.
 */
function quietStatistics(url: URL): WireStatistics {
  const today = new Date(`${TODAY}T00:00:00Z`);
  const monthAgo = new Date(today);
  monthAgo.setUTCMonth(monthAgo.getUTCMonth() - 1);
  const from = dayOf(url.searchParams.get("dateFrom"), monthAgo);
  const to = dayOf(url.searchParams.get("dateTo"), today);
  const hourly = url.searchParams.get("hourly") === "true";
  const step = hourly ? 3_600_000 : 86_400_000;
  const end = to.getTime() + (hourly ? 23 * 3_600_000 : 0);
  const zeros: Record<string, number> = {};
  for (let at = from.getTime(); at <= end; at += step) {
    zeros[`${new Date(at).toISOString().slice(0, 19)}Z`] = 0;
  }
  return {
    TotalRequestsServed: 0,
    TotalCpuUsed: 0,
    TotalMonthlyCost: 0,
    AverageCpuTimePerExecution: 0,
    RequestsServedChart: zeros,
    AverageCpuTimeChart: {},
    TotalCpuTimeChart: { ...zeros },
  };
}

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

type Route = (ctx: {
  state: FakeState;
  /** The fake storage host's store, when the fake was made with one. */
  storage: FakeStorageState | undefined;
  url: URL;
  body: unknown;
  params: string[];
}) => Response;

function withScript(
  state: FakeState,
  id: string | undefined,
  then: (entry: FakeScript) => Response,
): Response {
  const entry = state.scripts.get(Number(id));
  return entry ? then(entry) : notFound("Edge Script");
}

function withZone(
  state: FakeState,
  id: string | undefined,
  then: (zone: FakePullZone) => Response,
): Response {
  const zone = state.pullZones.get(Number(id));
  return zone ? then(zone) : zoneNotFound();
}

function bodyField(body: unknown, key: string): unknown {
  return body && typeof body === "object"
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

function publish(entry: FakeScript, uuid: string | null): Response {
  if (uuid === null) {
    // Every publish makes a release of the script's code, changed or not.
    const id =
      Math.max(3000, ...entry.releases.map((release) => release.Id)) + 1;
    for (const release of entry.releases) release.Status = 0;
    entry.releases.unshift({
      Id: id,
      Deleted: false,
      Code: entry.code,
      Uuid: `release-uuid-${id}`,
      Note: null,
      Author: "Fake Author",
      AuthorEmail: "author@example.com",
      CommitSha: null,
      Status: 1,
      DateReleased: NOW,
      DatePublished: NOW,
    });
    entry.script.CurrentReleaseId = id;
    return empty(204);
  }
  const target = entry.releases.find(
    (release) => release.Uuid === uuid && !release.Deleted,
  );
  // An unknown release is a 400 with no body, not a 404.
  if (!target) return empty(400);
  for (const release of entry.releases) release.Status = 0;
  target.Status = 1;
  target.DatePublished = NOW;
  entry.script.CurrentReleaseId = target.Id;
  return empty(204);
}

const routes: Array<[string, RegExp, Route]> = [
  [
    "GET",
    /^\/compute\/script$/,
    ({ state, url }) => {
      const types = url.searchParams.getAll("type").map(Number);
      const withZones =
        url.searchParams.get("includeLinkedPullzones") === "true";
      const search = url.searchParams.get("search")?.toLowerCase();
      const items = [...state.scripts.values()]
        .map((entry) => entry.script)
        .filter((script) => !script.Deleted)
        .filter(
          (script) => types.length === 0 || types.includes(script.ScriptType),
        )
        .filter(
          (script) => !search || script.Name.toLowerCase().includes(search),
        )
        .map((script) => ({
          ...script,
          LinkedPullZones: withZones ? script.LinkedPullZones : null,
        }));
      return answer(
        ListEdgeScriptsEndpointListEdgeScriptsByAccountResponseStatus200,
        200,
        page(items, url),
      );
    },
  ],
  [
    "POST",
    /^\/compute\/script$/,
    ({ state, body }) => {
      const name = bodyField(body, "Name");
      const type = bodyField(body, "ScriptType");
      if (typeof name !== "string" || name.trim() === "") {
        return refusal("script.name_required", "Name", "Name is required.");
      }
      if (type !== 0 && type !== 1 && type !== 2) {
        return refusal(
          "script.type_invalid",
          "ScriptType",
          "Invalid script type.",
        );
      }
      // A name already taken is accepted: a second script of that name is made (recorded on staging, 2026-11-24).
      const id = state.nextId++;
      const script: WireScript = {
        Id: id,
        Name: name,
        LastModified: NOW,
        ScriptType: type,
        CurrentReleaseId: -1,
        EdgeScriptVariables: [],
        Deleted: false,
        LinkedPullZones: [],
        Integration: null,
        DefaultHostname: null,
        SystemHostname: null,
        DeploymentKey: "CANARY-deployment-key-do-not-print",
        RepositoryId: null,
        IntegrationId: null,
        MonthlyCost: 0,
        MonthlyRequestCount: 0,
        MonthlyCpuTime: 0,
      };
      if (bodyField(body, "CreateLinkedPullZone") === true) {
        const zoneId = state.nextId++;
        const zoneNameField = bodyField(body, "LinkedPullZoneName");
        const zoneName =
          typeof zoneNameField === "string" && zoneNameField
            ? zoneNameField
            : `${name}-zone`;
        // As recorded on staging, 2026-11-24: the zone answers to two hostnames, both managed and
        // certified, its system one and the one the script gives as its own; the script reports both
        // with a scheme, where the zone lists them bare.
        const systemHostname = `${zoneName}.b-cdn.test`;
        const hostname = `${zoneName}.bunny-run.test`;
        const managed = {
          ForceSSL: false,
          IsManagedHostname: true,
          HasCertificate: true,
          Certificate: null,
          CertificateKey: null,
          CertificateKeyType: 0,
          CertificateProvisionType: 3,
        } as const;
        state.pullZones.set(zoneId, {
          Id: zoneId,
          Name: zoneName,
          OriginUrl: `https://${name}.origin.example.net`,
          Enabled: true,
          // A zone names the script it was made for (seen on staging, 2026-11-24).
          EdgeScriptId: id,
          Hostnames: [
            {
              ...managed,
              Id: state.nextId++,
              Value: systemHostname,
              IsSystemHostname: true,
            },
            {
              ...managed,
              Id: state.nextId++,
              Value: hostname,
              IsSystemHostname: false,
            },
          ],
        });
        script.LinkedPullZones = [
          {
            Id: zoneId,
            PullZoneName: zoneName,
            DefaultHostname: `https://${hostname}`,
          },
        ];
        script.DefaultHostname = `https://${hostname}`;
        script.SystemHostname = `https://${systemHostname}`;
      }
      state.scripts.set(id, {
        script,
        secrets: [],
        releases: [],
        code: DEFAULT_CODE,
      });
      // The one answer whose date carries a zone.
      return answer(CreateEdgeScriptEndpointAddScriptResponseStatus201, 201, {
        ...script,
        LastModified: `${NOW_WITH_FRACTION}Z`,
      });
    },
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) =>
        answer(
          GetEdgeScriptByIdEndpointGetEdgeScriptByIdResponseStatus200,
          200,
          entry.script,
        ),
      ),
  ],
  [
    "DELETE",
    /^\/compute\/script\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => {
        state.scripts.delete(entry.script.Id);
        // A zone made for the script outlives it, and names no script any more (recorded on staging, 2026-11-24).
        for (const zone of state.pullZones.values()) {
          if (zone.EdgeScriptId === entry.script.Id) zone.EdgeScriptId = -1;
        }
        return empty(204);
      }),
  ],
  [
    "POST",
    /^\/compute\/script\/(\d+)\/code$/,
    ({ state, params, body }) =>
      withScript(state, params[0], (entry) => {
        const code = bodyField(body, "Code");
        if (typeof code !== "string") {
          return refusal("script.code_required", "Code", "Code is required.");
        }
        entry.code = code;
        return empty(204);
      }),
  ],
  [
    "POST",
    /^\/compute\/script\/(\d+)\/publish$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => publish(entry, null)),
  ],
  [
    "POST",
    /^\/compute\/script\/(\d+)\/publish\/([^/]+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) =>
        publish(entry, decodeURIComponent(params[1] ?? "")),
      ),
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)\/releases$/,
    ({ state, params, url }) =>
      withScript(state, params[0], (entry) =>
        answer(
          GetEdgeScriptReleaseEndpointGetReleasesResponseStatus200,
          200,
          releaseListing(entry, url, state.pagedReleases),
        ),
      ),
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)\/statistics$/,
    ({ state, params, url }) =>
      withScript(state, params[0], (entry) => {
        return answer(
          EdgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpointResponseStatus200,
          200,
          !entry.statistics
            ? quietStatistics(url)
            : url.searchParams.get("hourly") === "true"
              ? entry.statistics.hourly
              : entry.statistics.daily,
        );
      }),
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)\/secrets$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) =>
        answer(
          ListEdgeScriptSecretsEndpointListEdgeScriptSecretsResponseStatus200,
          200,
          {
            Secrets: entry.secrets.map(({ Id, Name, LastModified }) => ({
              Id,
              Name,
              LastModified,
            })),
          },
        ),
      ),
  ],
  [
    "PUT",
    /^\/compute\/script\/(\d+)\/variables$/,
    ({ state, params, body }) =>
      withScript(state, params[0], (entry) => {
        const name = bodyField(body, "Name");
        const value = bodyField(body, "DefaultValue");
        if (typeof name !== "string" || name === "") {
          return refusal("variable.name_required", "Name", "Name is required.");
        }
        // A name is its exact spelling, and a secret may hold the same one.
        const existing = entry.script.EdgeScriptVariables.find(
          (variable) => variable.Name === name,
        );
        if (existing) {
          existing.DefaultValue = typeof value === "string" ? value : null;
          return empty(204);
        }
        const created = {
          Id: state.nextId++,
          Name: name,
          Required: bodyField(body, "Required") === true,
          DefaultValue: typeof value === "string" ? value : null,
        };
        entry.script.EdgeScriptVariables.push(created);
        return answer(
          UpsertEdgeScriptVariableEndpointUpsertEdgeScriptVariableResponseStatus200,
          200,
          created,
        );
      }),
  ],
  [
    "PUT",
    /^\/compute\/script\/(\d+)\/secrets$/,
    ({ state, params, body }) =>
      withScript(state, params[0], (entry) => {
        const name = bodyField(body, "Name");
        const value = bodyField(body, "Secret");
        if (typeof name !== "string" || name === "") {
          return refusal("secret.name_required", "Name", "Name is required.");
        }
        if (typeof value !== "string") {
          return refusal(
            "secret.value_required",
            "Secret",
            "Secret is required.",
          );
        }
        // A name is its exact spelling, and a variable may hold the same one.
        const existing = entry.secrets.find((secret) => secret.Name === name);
        if (existing) {
          existing.value = value;
          return empty(204);
        }
        const id = state.nextId++;
        entry.secrets.push({ Id: id, Name: name, LastModified: NOW, value });
        return answer(
          UpsertEdgeScriptSecretEndpointUpsertEdgeScriptSecretResponseStatus200,
          200,
          { Id: id, Name: name, LastModified: NOW_WITH_FRACTION },
        );
      }),
  ],
  [
    "DELETE",
    /^\/compute\/script\/(\d+)\/variables\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => {
        const variables = entry.script.EdgeScriptVariables;
        const index = variables.findIndex(
          (variable) => variable.Id === Number(params[1]),
        );
        if (index === -1) return notFound("environment variable");
        variables.splice(index, 1);
        return empty(204);
      }),
  ],
  [
    "DELETE",
    /^\/compute\/script\/(\d+)\/secrets\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => {
        const index = entry.secrets.findIndex(
          (secret) => secret.Id === Number(params[1]),
        );
        if (index === -1) return notFound("secret");
        entry.secrets.splice(index, 1);
        return empty(204);
      }),
  ],
  [
    "GET",
    /^\/pullzone\/loadFreeCertificate$/,
    ({ state, url }) => {
      const hostname = url.searchParams.get("hostname") ?? "";
      const match = findHostname(state, hostname);
      // The endpoint is keyed by hostname alone, across the whole account.
      if (!match) return hostnameNotFound(404, "hostname");
      if (state.certificateRefused.has(hostname.toLowerCase())) {
        return refusal(
          "pullzone.certificate_request_failed",
          "hostname",
          `The domain ${hostname} is not pointing to our servers.`,
        );
      }
      if (!state.certificateSilent.has(hostname.toLowerCase())) {
        match.HasCertificate = true;
        match.CertificateProvisionType = 1;
      }
      return empty(200);
    },
  ],
  [
    "GET",
    /^\/pullzone\/(\d+)$/,
    ({ state, params }) =>
      withZone(state, params[0], (zone) =>
        answer(PullZonePublicIndexResponseStatus200, 200, zone),
      ),
  ],
  [
    // Sent by nothing in `bunny scripts`: the recorder removes the pull zone its creation session made.
    "DELETE",
    /^\/pullzone\/(\d+)$/,
    ({ state, params }) =>
      withZone(state, params[0], (zone) => {
        state.pullZones.delete(zone.Id);
        return empty(204);
      }),
  ],
  [
    "POST",
    /^\/pullzone\/(\d+)\/addHostname$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const hostname = bodyField(body, "Hostname");
        if (typeof hostname !== "string" || !HOSTNAME_PATTERN.test(hostname)) {
          // Recorded on staging (2026-11-25) for a name with a space and a "!": not a refusal, a failure of the API's own.
          return json(500, { Message: "An error has occurred." });
        }
        if (findHostname(state, hostname)) {
          return refusal(
            "pullzone.hostname_already_registered",
            "Hostname",
            "The hostname is already registered.",
          );
        }
        zone.Hostnames.push({
          Id: state.nextId++,
          Value: hostname,
          ForceSSL: false,
          IsSystemHostname: false,
          IsManagedHostname: false,
          HasCertificate: false,
          Certificate: null,
          CertificateKey: null,
          CertificateKeyType: 0,
          CertificateProvisionType: 0,
        });
        return empty(204);
      }),
  ],
  [
    "DELETE",
    /^\/pullzone\/(\d+)\/removeHostname$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const hostname = bodyField(body, "Hostname");
        const index = zone.Hostnames.findIndex(
          (entry) =>
            typeof hostname === "string" && sameName(entry.Value, hostname),
        );
        if (index === -1) return hostnameNotFound(400, "Hostname");
        // Not recorded: no session tries to remove a system hostname.
        if (zone.Hostnames[index]?.IsSystemHostname) {
          return refusal(
            "pullzone.hostname_not_removable",
            "Hostname",
            "The hostname cannot be removed.",
          );
        }
        zone.Hostnames.splice(index, 1);
        return empty(204);
      }),
  ],
  [
    "POST",
    /^\/pullzone\/(\d+)\/setForceSSL$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const hostname = bodyField(body, "Hostname");
        const force = bodyField(body, "ForceSSL");
        const entry = zone.Hostnames.find(
          (candidate) =>
            typeof hostname === "string" && sameName(candidate.Value, hostname),
        );
        if (!entry || typeof force !== "boolean") {
          return hostnameNotFound(400, "Hostname");
        }
        // Recorded: Force SSL cannot be turned on for a hostname without a certificate. Turning it off is accepted.
        if (force && !entry.HasCertificate) {
          return refusal(
            "pullzone.hostname_ssl_not_enabled",
            "Hostname",
            "The requested hostname does not support SSL",
          );
        }
        entry.ForceSSL = force;
        return empty(204);
      }),
  ],
  [
    "GET",
    /^\/pullzone$/,
    ({ state, url }) => {
      // As the spec has the list when no page is asked for: an array, not an envelope. The search matches any part of a name, as the storage-zone list's does; what the API's matches is not known.
      const search = url.searchParams.get("search")?.toLowerCase();
      return answer(
        PullZonePublicIndexAllResponseStatus200,
        200,
        [...state.pullZones.values()].filter(
          (zone) => !search || zone.Name.toLowerCase().includes(search),
        ),
      );
    },
  ],
  [
    "POST",
    /^\/pullzone$/,
    ({ state, body }) => {
      const name = bodyField(body, "Name");
      // Invented, as `ZONE_INFERENCES` says: nothing was recorded for this route.
      if (typeof name !== "string" || name === "") {
        return refusal("pullzone.invalid", "Name", "Name is required.");
      }
      // Invented too. The owner's word (2026-12-03) is that the API finds a hostname that is available for a new zone, so this refusal may never come from the API; it is kept as the case the deploy's hint is written for.
      if ([...state.pullZones.values()].some((zone) => zone.Name === name)) {
        return refusal(
          "pullzone.name_taken",
          "Name",
          "The pull zone name is already taken.",
        );
      }
      const origin = originIn(state, body);
      if (origin === "refused") return storageZoneNotFound();
      const id = state.nextId++;
      const zone: FakePullZone = {
        Id: id,
        Name: name,
        OriginUrl: "",
        Enabled: true,
        ...origin,
        // The system hostname, in the form the seeded zones have theirs.
        Hostnames: [
          {
            Id: state.nextId++,
            Value: `${name}.b-cdn.test`,
            ForceSSL: false,
            IsSystemHostname: true,
            IsManagedHostname: false,
            HasCertificate: true,
            Certificate: null,
            CertificateKey: null,
            CertificateKeyType: 0,
            CertificateProvisionType: 4,
          },
        ],
      };
      state.pullZones.set(id, zone);
      servedBy(state, zone);
      // The spec types this 201 empty, and so it is sent.
      return empty(201);
    },
  ],
  [
    "POST",
    /^\/pullzone\/(\d+)$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const origin = originIn(state, body);
        if (origin === "refused") return storageZoneNotFound();
        // Of the settings a zone has, the fake keeps the two a deploy with assets sends.
        Object.assign(zone, origin);
        servedBy(state, zone);
        return answer(PullZonePublicUpdatePullZoneResponseStatus200, 200, zone);
      }),
  ],
  [
    "POST",
    /^\/pullzone\/(\d+)\/edgerules\/addOrUpdate$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const rule = Schema.decodeUnknownOption(EdgeRuleV2Model)(body, {
          onExcessProperty: "error",
        });
        if (rule._tag === "None") {
          // Invented, as `ZONE_INFERENCES` says.
          return refusal("pullzone.invalid", "EdgeRule", "Invalid edge rule.");
        }
        const sent: WireEdgeRule = Schema.encodeSync(EdgeRuleV2Model)(
          rule.value,
        );
        const rules = zone.EdgeRules ?? [];
        if (typeof sent.Guid !== "string") {
          // No `Guid`: a new rule, which is given one.
          zone.EdgeRules = [
            ...rules,
            { ...sent, Guid: guidOf(state.nextId++) },
          ];
          return empty(201);
        }
        const held = rules.find((one) => one.Guid === sent.Guid);
        if (held === undefined) {
          return json(404, {
            ErrorKey: "pullzone.edgerule_not_found",
            Field: "Guid",
            Message: "The requested edge rule was not found",
          });
        }
        if (held.ReadOnly === true) {
          return refusal(
            "pullzone.edgerule_readonly",
            "Guid",
            "The edge rule is read-only.",
          );
        }
        // The rule sent stands in place of the one held, under its `Guid`.
        zone.EdgeRules = rules.map((one) => (one === held ? sent : one));
        return empty(201);
      }),
  ],
  [
    "GET",
    /^\/storagezone$/,
    ({ state, url }) => {
      const search = url.searchParams.get("search")?.toLowerCase();
      return answer(
        StorageZonePublicIndexAllResponseStatus200,
        200,
        state.storageZones.filter(
          (zone) => !search || zone.Name.toLowerCase().includes(search),
        ),
      );
    },
  ],
  [
    "POST",
    /^\/storagezone$/,
    ({ state, storage, body }) => {
      const name = bodyField(body, "Name");
      const region = bodyField(body, "Region");
      // Invented, as `ZONE_INFERENCES` says: nothing was recorded for this route.
      if (typeof name !== "string" || name === "") {
        return refusal("storagezone.invalid", "Name", "Name is required.");
      }
      if (typeof region !== "string" || region === "") {
        return refusal("storagezone.invalid", "Region", "Region is required.");
      }
      // A zone marked deleted still holds its name. Invented too.
      if (state.storageZones.some((zone) => zone.Name === name)) {
        return refusal(
          "storagezone.name_taken",
          "Name",
          "The storage zone name is already taken.",
        );
      }
      const id = state.nextId++;
      const zone: FakeStorageZone = {
        Id: id,
        Name: name,
        Region: region,
        Password: zonePasswordOf(id),
        Deleted: false,
        PullZones: [],
      };
      state.storageZones.push(zone);
      // The new zone is on the storage host too, with its password and nothing in it.
      storage?.zones.set(
        name,
        emptyZone({ id, password: zone.Password, region }),
      );
      return answer(StorageZonePublicAddResponseStatus201, 201, zone);
    },
  ],
  [
    "GET",
    /^\/storagezone\/(\d+)$/,
    ({ state, params }) => {
      const zone = state.storageZones.find(
        (candidate) => candidate.Id === Number(params[0]),
      );
      return zone
        ? answer(StorageZonePublicIndexResponseStatus200, 200, zone)
        : empty(404);
    },
  ],
  [
    "GET",
    /^\/user$/,
    ({ state }) => {
      // Typed by hand, as `HAND_TYPED` says: no generated schema has this answer.
      const user: WireUser = { AccountId: state.accountId };
      return json(200, user);
    },
  ],
  [
    "GET",
    /^\/dnszone$/,
    ({ state, url }) => {
      const search = url.searchParams.get("search")?.toLowerCase();
      const items = state.dnsZones.filter(
        (zone) => !search || zone.Domain.toLowerCase().includes(search),
      );
      return answer(DnsZonePublicIndexResponseStatus200, 200, page(items, url));
    },
  ],
];

function findHostname(
  state: FakeState,
  hostname: string,
): WireHostname | undefined {
  for (const zone of state.pullZones.values()) {
    const match = zone.Hostnames.find((entry) =>
      sameName(entry.Value, hostname),
    );
    if (match) return match;
  }
  return undefined;
}

/** A rule's `Guid` in the fake: a UUID that holds the number it was made from, so no two rules share one. */
function guidOf(id: number): string {
  return `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
}

/** What Core answers for a storage zone a pull zone is pointed at and that is not there. Invented, as `ZONE_INFERENCES` says. */
function storageZoneNotFound(): Response {
  return refusal(
    "pullzone.storagezone_not_found",
    "StorageZoneId",
    "The requested storage zone was not found.",
  );
}

/**
 * The origin a body asks for: its `OriginType` and its `StorageZoneId`,
 * each kept only when the body holds it, so that a zone sent one without
 * the other shows it. `refused` for a storage zone id the account has no
 * zone under.
 */
function originIn(
  state: FakeState,
  body: unknown,
): Pick<FakePullZone, "OriginType" | "StorageZoneId"> | "refused" {
  const type = bodyField(body, "OriginType");
  const storageZoneId = bodyField(body, "StorageZoneId");
  if (
    typeof storageZoneId === "number" &&
    !state.storageZones.some((zone) => zone.Id === storageZoneId)
  ) {
    return "refused";
  }
  return {
    ...(Schema.is(PullZoneOriginType)(type) ? { OriginType: type } : {}),
    ...(typeof storageZoneId === "number"
      ? { StorageZoneId: storageZoneId }
      : {}),
  };
}

/** Lists the pull zone under the storage zone it now serves from, and under no other: a storage zone answers with its pull zones. */
function servedBy(state: FakeState, zone: FakePullZone): void {
  if (zone.StorageZoneId === undefined) return;
  for (const storage of state.storageZones) {
    const others = storage.PullZones.filter((one) => one.Id !== zone.Id);
    storage.PullZones =
      storage.Id === zone.StorageZoneId
        ? [...others, { Id: zone.Id, Name: zone.Name }]
        : others;
  }
}

/** Each route as method and path pattern, for a test that must reach them all. */
export const ROUTE_PATTERNS: ReadonlyArray<{
  method: string;
  pattern: RegExp;
}> = routes.map(([method, pattern]) => ({ method, pattern }));

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function faultResponse(fault: Fault): Response {
  if (fault.body === undefined) return empty(fault.status);
  if (typeof fault.body === "string") {
    return new Response(fault.body, {
      status: fault.status,
      headers: { "content-type": fault.contentType ?? "text/plain" },
    });
  }
  return new Response(JSON.stringify(fault.body), {
    status: fault.status,
    headers: { "content-type": fault.contentType ?? JSON_TYPE },
  });
}

export function createFakeApi(options?: {
  state?: FakeState;
  validKeys?: Iterable<string>;
  /** The store of the fake storage host of the same account: a storage zone this fake creates is put there too. */
  storage?: FakeStorageState;
}): FakeApi {
  const state = options?.state ?? seedState();
  const storage = options?.storage;
  const log: LoggedRequest[] = [];
  const faults: Fault[] = [];
  const validKeys = new Set(options?.validKeys ?? []);
  const seen = new Map<Fault, number>();

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = await readBody(request);
    const entry: LoggedRequest = {
      method: request.method,
      path: url.pathname,
      query: [...url.searchParams.entries()].sort(
        (a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]),
      ),
      body,
      accessKey: request.headers.get("AccessKey"),
      userAgent: request.headers.get("User-Agent"),
      status: 0,
      handled: true,
    };
    log.push(entry);

    const respond = (response: Response): Response => {
      entry.status = response.status;
      return response;
    };

    if (!entry.accessKey || !validKeys.has(entry.accessKey)) {
      return respond(
        /^\/(pullzone|dnszone|storagezone)(\/|$)/.test(url.pathname)
          ? coreUnauthenticated()
          : unauthenticated(),
      );
    }

    for (const fault of faults) {
      const pathMatches =
        typeof fault.path === "string"
          ? fault.path === url.pathname
          : fault.path.test(url.pathname);
      if (fault.method !== request.method || !pathMatches) continue;
      const count = seen.get(fault) ?? 0;
      seen.set(fault, count + 1);
      const skipped = fault.after ?? 0;
      if (count < skipped) continue;
      if (fault.times !== undefined && count - skipped >= fault.times) continue;
      return respond(faultResponse(fault));
    }

    // A body the API would not read as JSON is not read as JSON here either.
    if (
      body !== undefined &&
      !(request.headers.get("content-type") ?? "").includes("application/json")
    ) {
      return respond(empty(415));
    }

    for (const [method, pattern, route] of routes) {
      if (method !== request.method) continue;
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      return respond(
        route({ state, storage, url, body, params: match.slice(1) }),
      );
    }

    entry.handled = false;
    return respond(
      json(501, {
        Message: `fake-api: no route for ${request.method} ${url.pathname}`,
      }),
    );
  }

  return { state, log, faults, validKeys, handle };
}

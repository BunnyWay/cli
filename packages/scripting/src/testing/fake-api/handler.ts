/**
 * A stateful fake of the bunny.net routes `bunny scripts` calls: the Compute
 * script routes, the Core pull-zone hostname routes and `GET /dnszone`.
 *
 * It is a plain `(Request) => Promise<Response>`, so it mounts on an
 * in-memory client or on `Bun.serve` unchanged. It reads request bodies and
 * stores what is written: a write is visible to the next read.
 *
 * It refuses what the API refuses. Where the live answer is not recorded yet,
 * the reply is written from the OpenAPI spec and listed in `FROM_SPEC`.
 */
import {
  type FakePullZone,
  type FakeScript,
  type FakeState,
  seedState,
  type WireHostname,
  type WireScript,
} from "./seed.ts";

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
  /** Keys the fake accepts; anything else is answered 401 with an empty body. */
  validKeys: Set<string>;
  handle: (request: Request) => Promise<Response>;
}

/** Replies not yet tied to a recording, by route. Conformance reports this list. */
export const FROM_SPEC: ReadonlyArray<string> = [
  "GET /compute/script",
  "POST /compute/script",
  "GET /compute/script/{id}",
  "DELETE /compute/script/{id}",
  "POST /compute/script/{id}/code",
  "POST /compute/script/{id}/publish",
  "POST /compute/script/{id}/publish/{uuid}",
  "GET /compute/script/{id}/releases",
  "GET /compute/script/{id}/statistics",
  "GET /compute/script/{id}/secrets",
  "PUT /compute/script/{id}/variables",
  "PUT /compute/script/{id}/secrets",
  "DELETE /compute/script/{id}/variables/{variableId}",
  "DELETE /compute/script/{id}/secrets/{secretId}",
  "GET /pullzone/{id}",
  "POST /pullzone/{id}/addHostname",
  "DELETE /pullzone/{id}/removeHostname",
  "POST /pullzone/{id}/setForceSSL",
  "GET /pullzone/loadFreeCertificate",
  "GET /dnszone",
];

/** Served only for the snapshots of commands outside `bunny scripts`; no recording is planned for them. */
export const OUTSIDE_ROUTES: ReadonlyArray<string> = [
  "GET /storagezone",
  "GET /storagezone/{id}",
];

/** Unrecorded: the page size the API uses when none is asked for. */
export const DEFAULT_PER_PAGE = 1000;

const JSON_TYPE = "application/json; charset=utf-8";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": JSON_TYPE },
  });
}

function empty(status: number): Response {
  return new Response(null, { status });
}

/** The error body Core and Compute send with a 400. */
function refusal(errorKey: string, field: string, message: string): Response {
  return json(400, { ErrorKey: errorKey, Field: field, Message: message });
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

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

type Route = (ctx: {
  state: FakeState;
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
  // Compute answers a missing script with an empty 404.
  return entry ? then(entry) : empty(404);
}

function withZone(
  state: FakeState,
  id: string | undefined,
  then: (zone: FakePullZone) => Response,
): Response {
  const zone = state.pullZones.get(Number(id));
  return zone ? then(zone) : empty(404);
}

function bodyField(body: unknown, key: string): unknown {
  return body && typeof body === "object"
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

function publish(entry: FakeScript, uuid: string | null): Response {
  const now = "2026-03-05T12:00:00Z";
  if (uuid === null) {
    if (entry.draft === null) {
      return refusal("script.nothing_to_publish", "Code", "Nothing to publish");
    }
    const id =
      Math.max(3000, ...entry.releases.map((release) => release.Id)) + 1;
    for (const release of entry.releases) release.Status = 0;
    entry.releases.unshift({
      Id: id,
      Deleted: false,
      Code: entry.draft,
      Uuid: `release-uuid-${id}`,
      Note: null,
      Author: null,
      AuthorEmail: null,
      CommitSha: null,
      Status: 1,
      DateReleased: now,
      DatePublished: now,
    });
    entry.draft = null;
    entry.script.CurrentReleaseId = id;
    return empty(204);
  }
  const target = entry.releases.find(
    (release) => release.Uuid === uuid && !release.Deleted,
  );
  if (!target) return empty(404);
  for (const release of entry.releases) release.Status = 0;
  target.Status = 1;
  target.DatePublished = now;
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
      return json(200, page(items, url));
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
      const taken = [...state.scripts.values()].some((entry) =>
        sameName(entry.script.Name, name),
      );
      if (taken) {
        return refusal(
          "script.name_taken",
          "Name",
          "A script with this name already exists.",
        );
      }
      const id = state.nextId++;
      const script: WireScript = {
        Id: id,
        Name: name,
        LastModified: "2026-03-05T12:00:00Z",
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
        const hostname = `${zoneName}.b-cdn.test`;
        state.pullZones.set(zoneId, {
          Id: zoneId,
          Name: zoneName,
          OriginUrl: `https://${name}.origin.example.net`,
          Enabled: true,
          Hostnames: [
            {
              Id: state.nextId++,
              Value: hostname,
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
        });
        script.LinkedPullZones = [
          { Id: zoneId, PullZoneName: zoneName, DefaultHostname: hostname },
        ];
        script.DefaultHostname = hostname;
      }
      state.scripts.set(id, {
        script,
        secrets: [],
        releases: [],
        draft: null,
        statistics: {
          daily: emptyStatistics(),
          hourly: emptyStatistics(),
        },
      });
      return json(201, script);
    },
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => json(200, entry.script)),
  ],
  [
    "DELETE",
    /^\/compute\/script\/(\d+)$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) => {
        state.scripts.delete(entry.script.Id);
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
        const live = entry.releases.find((release) => release.Status === 1);
        entry.draft = live?.Code === code ? null : code;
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
        json(200, page(entry.releases, url)),
      ),
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)\/statistics$/,
    ({ state, params, url }) =>
      withScript(state, params[0], (entry) =>
        json(
          200,
          url.searchParams.get("hourly") === "true"
            ? entry.statistics.hourly
            : entry.statistics.daily,
        ),
      ),
  ],
  [
    "GET",
    /^\/compute\/script\/(\d+)\/secrets$/,
    ({ state, params }) =>
      withScript(state, params[0], (entry) =>
        json(200, {
          Secrets: entry.secrets.map(({ Id, Name, LastModified }) => ({
            Id,
            Name,
            LastModified,
          })),
        }),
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
        if (entry.secrets.some((secret) => sameName(secret.Name, name))) {
          return refusal(
            "variable.name_conflict",
            "Name",
            "A secret with this name already exists.",
          );
        }
        const existing = entry.script.EdgeScriptVariables.find((variable) =>
          sameName(variable.Name, name),
        );
        if (existing) {
          existing.DefaultValue = typeof value === "string" ? value : null;
        } else {
          entry.script.EdgeScriptVariables.push({
            Id: state.nextId++,
            Name: name,
            Required: bodyField(body, "Required") === true,
            DefaultValue: typeof value === "string" ? value : null,
          });
        }
        return empty(204);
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
        const held = entry.script.EdgeScriptVariables.some((variable) =>
          sameName(variable.Name, name),
        );
        if (held) {
          return refusal(
            "secret.name_conflict",
            "Name",
            "A variable with this name already exists.",
          );
        }
        const existing = entry.secrets.find((secret) =>
          sameName(secret.Name, name),
        );
        if (existing) {
          existing.value = value;
        } else {
          entry.secrets.push({
            Id: state.nextId++,
            Name: name,
            LastModified: "2026-03-05T12:00:00Z",
            value,
          });
        }
        return empty(204);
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
        if (index === -1) return empty(404);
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
        if (index === -1) return empty(404);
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
      if (!match) {
        return refusal(
          "pullzone.hostname_not_found",
          "Hostname",
          "The hostname is not registered on this account.",
        );
      }
      if (state.certificateRefused.has(hostname.toLowerCase())) {
        return refusal(
          "pullzone.certificate_failed",
          "Hostname",
          "The domain is not pointing to bunny.net.",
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
      withZone(state, params[0], (zone) => json(200, zone)),
  ],
  [
    "POST",
    /^\/pullzone\/(\d+)\/addHostname$/,
    ({ state, params, body }) =>
      withZone(state, params[0], (zone) => {
        const hostname = bodyField(body, "Hostname");
        if (typeof hostname !== "string" || !HOSTNAME_PATTERN.test(hostname)) {
          return refusal(
            "pullzone.hostname_invalid",
            "Hostname",
            "The hostname is invalid.",
          );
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
        if (index === -1 || zone.Hostnames[index]?.IsSystemHostname) {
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
          return refusal(
            "pullzone.hostname_not_found",
            "Hostname",
            "The hostname was not found on this pull zone.",
          );
        }
        entry.ForceSSL = force;
        return empty(204);
      }),
  ],
  [
    "GET",
    /^\/storagezone$/,
    ({ state, url }) => {
      const search = url.searchParams.get("search")?.toLowerCase();
      return json(
        200,
        state.storageZones.filter(
          (zone) => !search || zone.Name.toLowerCase().includes(search),
        ),
      );
    },
  ],
  [
    "GET",
    /^\/storagezone\/(\d+)$/,
    ({ state, params }) => {
      const zone = state.storageZones.find(
        (candidate) => candidate.Id === Number(params[0]),
      );
      return zone ? json(200, zone) : empty(404);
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
      return json(200, page(items, url));
    },
  ],
];

function emptyStatistics() {
  return {
    TotalRequestsServed: 0,
    TotalCpuUsed: 0,
    TotalMonthlyCost: 0,
    AverageCpuTimePerExecution: 0,
    RequestsServedChart: {},
    AverageCpuTimeChart: {},
    TotalCpuTimeChart: {},
  };
}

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
}): FakeApi {
  const state = options?.state ?? seedState();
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
      return respond(empty(401));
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
      return respond(route({ state, url, body, params: match.slice(1) }));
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

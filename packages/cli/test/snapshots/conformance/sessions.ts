/**
 * The three recording sessions, and the runner that sends their requests.
 *
 * A session is written once and run three ways: as a dry run that prints the
 * plan, against the real API by `record-session.ts`, and against the fake API
 * by `conformance.test.ts`. The same code builds the request in all three, so
 * the fake is asked exactly what the API was asked.
 *
 * Requests go through plain `fetch`, with no client in between: a client
 * would hide the status and the body this is here to record.
 */
import {
  type BodyKind,
  type Capture,
  type Exchange,
  isRecord,
  type QueryPair,
  type RecordedResponse,
  type SessionName,
} from "./types.ts";

export type Transport = (request: Request) => Promise<Response>;

/** Values the sessions set. All fixed and plainly fake; none is a credential. */
export const SESSION_FAKES = {
  variableName: "CONFORMANCE_VAR",
  mixedCaseName: "Mixed_Case",
  mixedCaseVariant: "MIXED_CASE",
  secretName: "CONFORMANCE_SECRET",
  variableValues: [
    "fake-variable-value-one",
    "fake-variable-value-two",
    "fake-variable-value-three",
    "fake-variable-value-four",
    "fake-variable-value-five",
  ],
  secretValues: [
    "fake-secret-value-one-not-a-real-secret",
    "fake-secret-value-two-not-a-real-secret",
    "fake-secret-value-three-not-a-real-secret",
  ],
  /** Sent in place of the key, to record what a refused key gets. */
  rejectedKey: "fake-rejected-key-not-a-real-key",
  invalidHostname: "cli conformance_invalid!",
} as const;

/** An id no account is expected to hold. Only ever read, never written to. */
export const MISSING_ID = 999999999;

export interface SessionParams {
  /** Makes the names the session creates unique; lower-case letters and digits. */
  suffix: string;
  /** `YYYY-MM-DD`, UTC: the last day of the statistics range. */
  today: string;
  /** A UUID no release has, for the publish-by-uuid refusal. */
  unknownUuid: string;
  /** Pull-zone session: the zone to add the hostname to. */
  pullZoneId?: number;
  /** Pull-zone session: a hostname the owner controls. */
  domain?: string;
  /** Pull-zone session: also issue a certificate for the domain. */
  issue: boolean;
}

export interface SendOptions {
  query?: QueryPair[];
  body?: unknown;
  /** "invalid" sends a fake key instead of the real one. */
  auth?: "key" | "invalid";
}

/** An unrecorded request, for cleanup. */
type RawSend = (
  method: string,
  path: string,
  options?: SendOptions,
) => Promise<RecordedResponse>;

export interface SessionContext {
  dryRun: boolean;
  /** Send a request and record the exchange under a label unique to the session. */
  send(
    label: string,
    method: string,
    path: string,
    options?: SendOptions,
  ): Promise<RecordedResponse>;
  /**
   * Register something the session is about to create, with the requests that
   * undo it. It is registered before the creating request is sent: a reply
   * lost on the way back must not leave the thing behind. Whatever is still
   * tracked when the session ends, or stops, is undone then. The undo answers
   * with a status; 404 means "not there", which is the state wanted.
   */
  track(what: string, undo: (raw: RawSend) => Promise<number>): () => void;
  /** A value a later request needs. Missing in a real run, the session stops. */
  need<T>(value: T | undefined, what: string, placeholder: T): T;
  /** A line for the printed plan. */
  note(text: string): void;
}

export interface RunOptions {
  session: SessionName;
  params: SessionParams;
  transport: Transport;
  baseUrl: string;
  key: string;
  dryRun: boolean;
  /** Aborts the request in flight; cleanup still runs. */
  signal?: AbortSignal;
  /** Called once the session body has ended and cleanup starts. */
  onCleanup?: () => void;
}

export interface RunResult {
  capture: Capture;
  /** One line per planned request or note, for the dry run. */
  plan: string[];
  /** What the session will create and remove, for the dry run. */
  creates: string[];
  /** What could not be undone. Empty after a clean run. */
  leftBehind: string[];
  /** Why the session stopped early, if it did. */
  error: Error | undefined;
}

const REQUEST_TIMEOUT_MS = 120_000;

/**
 * An error whose message this file wrote. Only these messages are ever shown:
 * an error from the runtime can quote what it failed on, a header value
 * included, so its message and its cause are never passed on.
 */
export class SessionError extends Error {}

const MIN_KEY_LENGTH = 16;

/**
 * Why a key cannot be sent as a header, in words that do not include it, or
 * null when it can. Checked before any request is built: the runtime's own
 * error for a header it cannot carry quotes the value.
 */
export function keyProblem(key: string): string | null {
  if (key.length < MIN_KEY_LENGTH) {
    return `it is ${key.length} characters long, too short to be an API key`;
  }
  if (!/^[\x21-\x7e]+$/.test(key)) {
    return "it holds a character that is not printable ASCII, or a space (look for quotes, a line break or a tab picked up by a paste)";
  }
  return null;
}

/** The kind of a foreign error: its class and code when they are plain words, never its message. */
function kindOf(cause: unknown): string {
  const plain = (value: unknown) =>
    typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value)
      ? value
      : undefined;
  const name =
    isRecord(cause) || cause instanceof Error ? cause.name : undefined;
  const code =
    isRecord(cause) || cause instanceof Error
      ? (cause as { code?: unknown }).code
      : undefined;
  return [plain(name) ?? "Error", plain(code)].filter(Boolean).join(", ");
}

function query(...pairs: Array<[string, string]>): QueryPair[] {
  return pairs.map(([name, value]) => ({ name, value }));
}

function ok(response: RecordedResponse): boolean {
  return response.status >= 200 && response.status < 300;
}

function field(body: unknown, key: string): unknown {
  return isRecord(body) ? body[key] : undefined;
}

function numberField(body: unknown, key: string): number | undefined {
  const value = field(body, key);
  return typeof value === "number" ? value : undefined;
}

function items(body: unknown, key: string): Record<string, unknown>[] {
  const value = field(body, key);
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function sameName(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}

async function readResponse(response: Response): Promise<RecordedResponse> {
  const contentType = response.headers.get("content-type");
  const text = await response.text();
  let bodyKind: BodyKind = "empty";
  let body: unknown = null;
  if (text !== "") {
    bodyKind = "text";
    body = text;
    if (contentType?.toLowerCase().includes("json")) {
      try {
        body = JSON.parse(text);
        bodyKind = "json";
      } catch {
        // Declared JSON, not JSON: kept as text, which is itself a finding.
      }
    }
  }
  return { status: response.status, contentType, bodyKind, body };
}

/** Run a session. It does not throw: a failure is in the result, after cleanup. */
export async function runSession(options: RunOptions): Promise<RunResult> {
  const exchanges: Exchange[] = [];
  const plan: string[] = [];
  const creates: string[] = [];
  const leftBehind: string[] = [];
  const labels = new Set<string>();
  const tracked: Array<{
    what: string;
    undo: (raw: RawSend) => Promise<number>;
  }> = [];

  async function request(
    method: string,
    path: string,
    sendOptions: SendOptions | undefined,
    signal: AbortSignal,
  ): Promise<RecordedResponse> {
    const url = new URL(`${options.baseUrl}${path}`);
    for (const pair of sendOptions?.query ?? []) {
      url.searchParams.append(pair.name, pair.value);
    }
    const headers: Record<string, string> = {
      AccessKey:
        sendOptions?.auth === "invalid"
          ? SESSION_FAKES.rejectedKey
          : options.key,
      Accept: "application/json",
    };
    const hasBody = sendOptions?.body !== undefined;
    if (hasBody) headers["Content-Type"] = "application/json";
    try {
      const response = await options.transport(
        new Request(url.toString(), {
          method,
          headers,
          body: hasBody ? JSON.stringify(sendOptions?.body) : undefined,
          // The key must not follow a redirect to another host.
          redirect: "error",
          signal,
        }),
      );
      return await readResponse(response);
    } catch (cause) {
      // Built here, from the error's kind alone.
      throw new SessionError(
        `the request could not be sent or its reply could not be read (${kindOf(cause)})`,
      );
    }
  }

  function describe(
    method: string,
    path: string,
    sendOptions?: SendOptions,
  ): string {
    const search = (sendOptions?.query ?? [])
      .map((pair) => `${pair.name}=${pair.value}`)
      .join("&");
    const json =
      sendOptions?.body === undefined ? "" : JSON.stringify(sendOptions.body);
    const body =
      json.length > 100 ? ` ${json.slice(0, 100)}...` : json && ` ${json}`;
    const auth = sendOptions?.auth === "invalid" ? " (with a fake key)" : "";
    return `${method} ${path}${search ? `?${search}` : ""}${body}${auth}`;
  }

  const context: SessionContext = {
    dryRun: options.dryRun,
    async send(label, method, path, sendOptions) {
      if (labels.has(label)) {
        throw new SessionError(
          `The label "${label}" is used twice in the session.`,
        );
      }
      labels.add(label);
      plan.push(
        `${label.padEnd(44)} ${describe(method, path, sendOptions)}`.trimEnd(),
      );
      if (options.dryRun) {
        return { status: 0, contentType: null, bodyKind: "empty", body: null };
      }
      const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS)];
      if (options.signal) signals.push(options.signal);
      let response: RecordedResponse;
      try {
        response = await request(
          method,
          path,
          sendOptions,
          AbortSignal.any(signals),
        );
      } catch (cause) {
        throw new SessionError(
          `${label}: ${cause instanceof SessionError ? cause.message : "the request failed"}`,
        );
      }
      exchanges.push({
        label,
        request: {
          method,
          path,
          query: sendOptions?.query ?? [],
          body: sendOptions?.body ?? null,
        },
        response,
      });
      return response;
    },
    track(what, undo) {
      creates.push(what);
      if (options.dryRun) return () => {};
      const entry = { what, undo };
      tracked.push(entry);
      return () => {
        const index = tracked.indexOf(entry);
        if (index !== -1) tracked.splice(index, 1);
      };
    },
    need(value, what, placeholder) {
      if (value !== undefined) return value;
      if (options.dryRun) return placeholder;
      throw new SessionError(`The session cannot continue without ${what}.`);
    },
    note(text) {
      plan.push(`  note: ${text}`);
    },
  };

  let error: Error | undefined;
  try {
    const problem = options.dryRun ? null : keyProblem(options.key);
    if (problem !== null) {
      throw new SessionError(`The API key cannot be used: ${problem}.`);
    }
    if (options.session === "script") {
      await scriptSession(context, options.params);
    } else if (options.session === "creation") {
      await creationSession(context, options.params);
    } else {
      await pullZoneSession(context, options.params);
    }
  } catch (cause) {
    error =
      cause instanceof SessionError
        ? cause
        : new SessionError(
            `The session failed unexpectedly (${kindOf(cause)}).`,
          );
  } finally {
    options.onCleanup?.();
    // Cleanup requests are not recorded and ignore the abort signal: an
    // interrupted session still removes what it created.
    const raw: RawSend = (method, path, sendOptions) =>
      request(
        method,
        path,
        sendOptions,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      );
    for (const entry of tracked.reverse()) {
      try {
        const status = await entry.undo(raw);
        // 404: already gone, which is the state wanted.
        if (!((status >= 200 && status < 300) || status === 404)) {
          leftBehind.push(`${entry.what} (the API answered ${status})`);
        }
      } catch (cause) {
        // A message this file wrote says what was left and why; any other error is named by nothing.
        leftBehind.push(
          cause instanceof SessionError
            ? `${entry.what}: ${cause.message}`
            : `${entry.what} (the request failed)`,
        );
      }
    }
  }

  return {
    capture: {
      session: options.session,
      options: { issue: options.params.issue },
      complete: error === undefined && leftBehind.length === 0,
      exchanges,
    },
    plan,
    creates,
    leftBehind,
    error,
  };
}

// ---------------------------------------------------------------------------
// The script session
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD`, `days` before the given day. */
function daysBefore(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function sampleCode(revision: number): string {
  return [
    'import * as BunnySDK from "https://esm.sh/@bunny.net/edgescript-sdk@0.11.2";',
    "",
    "BunnySDK.net.http.serve(",
    `  async () => new Response("cli conformance, revision ${revision}"),`,
    ");",
    "",
  ].join("\n");
}

export function scriptName(params: SessionParams): string {
  return `cli-conformance-${params.suffix}`;
}

async function scriptSession(
  ctx: SessionContext,
  params: SessionParams,
): Promise<void> {
  const name = scriptName(params);
  // The order the old client sends: the object's keys, a repeated `type`.
  const listQuery = query(
    ["includeLinkedPullzones", "true"],
    ["type", "1"],
    ["type", "2"],
  );

  // Tracked before it exists. Without an Id (the reply was lost, or held
  // none) the script is found by its name, which no other script has.
  let createdId: number | undefined;
  const scriptGone = ctx.track(`Edge Script "${name}"`, async (raw) => {
    let target = createdId;
    // Every page, with no filter: nothing here relies on how `search` matches.
    for (let page = 1; target === undefined && page <= 50; page++) {
      const found = await raw("GET", "/compute/script", {
        query: query(["page", String(page)], ["perPage", "1000"]),
      });
      if (!ok(found)) return found.status;
      target = numberField(
        items(found.body, "Items").find((script) => script.Name === name),
        "Id",
      );
      if (field(found.body, "HasMoreItems") !== true) break;
    }
    if (target === undefined) return 404;
    return (await raw("DELETE", `/compute/script/${target}`)).status;
  });
  const created = await ctx.send("script/create", "POST", "/compute/script", {
    body: { Name: name, ScriptType: 1, CreateLinkedPullZone: false },
  });
  createdId = ok(created) ? numberField(created.body, "Id") : undefined;
  const id = ctx.need<number | string>(
    createdId,
    "the Id of the script it created",
    "{id}",
  );
  const base = `/compute/script/${id}`;

  await ctx.send("scripts/list", "GET", "/compute/script", {
    query: listQuery,
  });
  await ctx.send("scripts/list/rejected-key", "GET", "/compute/script", {
    query: listQuery,
    auth: "invalid",
  });
  await ctx.send("script/get", "GET", base);
  await ctx.send("script/get/missing", "GET", `/compute/script/${MISSING_ID}`);
  await ctx.send("secrets/list/empty", "GET", `${base}/secrets`);
  await ctx.send("releases/list/empty", "GET", `${base}/releases`);

  // Publishing and releases.
  await ctx.send("publish/nothing-uploaded", "POST", `${base}/publish`, {
    body: {},
  });
  await ctx.send("code/upload", "POST", `${base}/code`, {
    body: { Code: sampleCode(1) },
  });
  // Does code that was uploaded and never published show as a release?
  await ctx.send("releases/list/before-publish", "GET", `${base}/releases`);
  await ctx.send("publish", "POST", `${base}/publish`, { body: {} });
  await ctx.send("publish/nothing-changed", "POST", `${base}/publish`, {
    body: {},
  });
  for (const revision of [2, 3]) {
    await ctx.send(`code/upload/revision-${revision}`, "POST", `${base}/code`, {
      body: { Code: sampleCode(revision) },
    });
    await ctx.send(`publish/revision-${revision}`, "POST", `${base}/publish`, {
      body: {},
    });
  }
  const releases = await ctx.send("releases/list", "GET", `${base}/releases`);
  await ctx.send("releases/list/paged", "GET", `${base}/releases`, {
    query: query(["page", "1"], ["perPage", "1000"]),
  });
  await ctx.send("releases/list/page-of-one", "GET", `${base}/releases`, {
    query: query(["page", "1"], ["perPage", "1"]),
  });
  await ctx.send("releases/list/second-page", "GET", `${base}/releases`, {
    query: query(["page", "2"], ["perPage", "1"]),
  });
  await ctx.send("releases/list/past-the-end", "GET", `${base}/releases`, {
    query: query(["page", "99"], ["perPage", "1"]),
  });
  // Roll back to the oldest release that can be published.
  const oldest = items(releases.body, "Items")
    .filter(
      (release) =>
        typeof release.Uuid === "string" && typeof release.Id === "number",
    )
    .sort((a, b) => (a.Id as number) - (b.Id as number))[0];
  const uuid = ctx.need<string>(
    typeof oldest?.Uuid === "string" ? oldest.Uuid : undefined,
    "the Uuid of a release",
    "{uuid}",
  );
  await ctx.send(
    "publish/by-uuid",
    "POST",
    `${base}/publish/${encodeURIComponent(uuid)}`,
    { body: {} },
  );
  await ctx.send("releases/list/after-rollback", "GET", `${base}/releases`);
  await ctx.send(
    "publish/by-uuid/unknown",
    "POST",
    `${base}/publish/${encodeURIComponent(params.unknownUuid)}`,
    { body: {} },
  );
  await ctx.send("script/get/after-publish", "GET", base);

  // Statistics: every form of the date query the commands send or will send.
  const from = daysBefore(params.today, 6);
  const to = params.today;
  const iso = (day: string) => `${day}T00:00:00.000Z`;
  const statistics = `${base}/statistics`;
  await ctx.send("stats/no-dates", "GET", statistics);
  await ctx.send("stats/date-only", "GET", statistics, {
    query: query(["dateFrom", from], ["dateTo", to]),
  });
  await ctx.send("stats/date-only/hourly", "GET", statistics, {
    query: query(["dateFrom", from], ["dateTo", to], ["hourly", "true"]),
  });
  await ctx.send("stats/iso", "GET", statistics, {
    query: query(["dateFrom", iso(from)], ["dateTo", iso(to)]),
  });
  await ctx.send("stats/iso/hourly", "GET", statistics, {
    query: query(
      ["dateFrom", iso(from)],
      ["dateTo", iso(to)],
      ["hourly", "true"],
    ),
  });
  await ctx.send("stats/iso-from/date-only-to", "GET", statistics, {
    query: query(["dateFrom", iso(from)], ["dateTo", to]),
  });
  await ctx.send("stats/date-only-from", "GET", statistics, {
    query: query(["dateFrom", from]),
  });

  // Variables and secrets.
  const variables = `${base}/variables`;
  const secrets = `${base}/secrets`;
  const [valueOne, valueTwo, valueThree, valueFour, valueFive] =
    SESSION_FAKES.variableValues;
  const [secretOne, secretTwo, secretThree] = SESSION_FAKES.secretValues;
  await ctx.send("variable/upsert/create", "PUT", variables, {
    body: { Name: SESSION_FAKES.variableName, DefaultValue: valueOne },
  });
  await ctx.send("variable/upsert/update", "PUT", variables, {
    body: { Name: SESSION_FAKES.variableName, DefaultValue: valueTwo },
  });
  await ctx.send("variable/upsert/mixed-case", "PUT", variables, {
    body: { Name: SESSION_FAKES.mixedCaseName, DefaultValue: valueThree },
  });
  await ctx.send("script/get/with-variables", "GET", base);
  // Same name in another case: a second variable, or an update of the first?
  await ctx.send("variable/upsert/case-variant", "PUT", variables, {
    body: { Name: SESSION_FAKES.mixedCaseVariant, DefaultValue: valueFour },
  });
  await ctx.send("script/get/after-case-variant", "GET", base);
  await ctx.send("secret/upsert/create", "PUT", secrets, {
    body: { Name: SESSION_FAKES.secretName, Secret: secretOne },
  });
  await ctx.send("secret/upsert/update", "PUT", secrets, {
    body: { Name: SESSION_FAKES.secretName, Secret: secretTwo },
  });
  await ctx.send("secrets/list", "GET", secrets);
  // A name held by the other kind, in both directions.
  await ctx.send("secret/upsert/name-held-by-variable", "PUT", secrets, {
    body: { Name: SESSION_FAKES.variableName, Secret: secretThree },
  });
  await ctx.send("variable/upsert/name-held-by-secret", "PUT", variables, {
    body: { Name: SESSION_FAKES.secretName, DefaultValue: valueFive },
  });
  const afterConflicts = await ctx.send(
    "script/get/after-conflicts",
    "GET",
    base,
  );
  const secretsAfter = await ctx.send(
    "secrets/list/after-conflicts",
    "GET",
    secrets,
  );
  const variableId = ctx.need<number | string>(
    numberField(
      items(afterConflicts.body, "EdgeScriptVariables").find((variable) =>
        sameName(variable.Name, SESSION_FAKES.variableName),
      ),
      "Id",
    ),
    "the Id of the variable it set",
    "{variableId}",
  );
  const secretId = ctx.need<number | string>(
    numberField(
      items(secretsAfter.body, "Secrets").find((secret) =>
        sameName(secret.Name, SESSION_FAKES.secretName),
      ),
      "Id",
    ),
    "the Id of the secret it set",
    "{secretId}",
  );
  await ctx.send("variable/delete", "DELETE", `${variables}/${variableId}`);
  await ctx.send(
    "variable/delete/again",
    "DELETE",
    `${variables}/${variableId}`,
  );
  await ctx.send("secret/delete", "DELETE", `${secrets}/${secretId}`);
  await ctx.send("secret/delete/again", "DELETE", `${secrets}/${secretId}`);

  // Deleting the script ends the session; what follows only reads or repeats.
  const deleted = await ctx.send("script/delete", "DELETE", base);
  if (ok(deleted)) scriptGone();
  await ctx.send("script/get/after-delete", "GET", base);
  await ctx.send("script/delete/again", "DELETE", base);
}

// ---------------------------------------------------------------------------
// The creation session
// ---------------------------------------------------------------------------

export function creationScriptName(params: SessionParams): string {
  return `cli-conformance-${params.suffix}-pz`;
}

/**
 * What a script says of the pull zone linked to it, and of itself. Nothing
 * else names a zone this session may remove.
 */
interface LinkedZone {
  id: number;
  name: string;
  /** The script that links it: a zone names its script too, and the two must agree. */
  scriptId: number;
  /** Every hostname the script reports, without scheme or case: its zone's, its own default one, its system one. */
  hostnames: ReadonlyArray<string>;
}

/** A hostname as it compares: the API gives a script's with a scheme and a zone's without. */
function bareHostname(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const bare = value
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return bare === "" ? undefined : bare;
}

function positiveId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * The pull zone a script answer links: exactly one, whole, or the answer is
 * not one this session acts on. "none" is an empty list; "unreadable" is
 * everything else, two zones included: the session made one script and
 * expects one zone, and removes nothing it did not expect. `asked` is the id
 * the answer was asked for, or the id the session holds for its script, and
 * `scriptName` the name the session gave its scripts: an answer about any other
 * script is unreadable too, so an id that is wrong at its source leads to no
 * delete.
 */
export function linkedZone(
  script: unknown,
  asked: number,
  scriptName: string,
): LinkedZone | "none" | "unreadable" {
  // An answer that is not the script that was asked for, or not a script of the session's name, says nothing about it.
  if (field(script, "Id") !== asked) return "unreadable";
  if (field(script, "Name") !== scriptName) return "unreadable";
  const list = field(script, "LinkedPullZones");
  if (!Array.isArray(list)) return "unreadable";
  if (list.length === 0) return "none";
  const zone: unknown = list[0];
  if (list.length !== 1 || !isRecord(zone)) return "unreadable";
  const id = positiveId(zone.Id);
  const scriptId = positiveId(field(script, "Id"));
  const name = zone.PullZoneName;
  const hostname = bareHostname(zone.DefaultHostname);
  if (
    id === undefined ||
    scriptId === undefined ||
    typeof name !== "string" ||
    name === "" ||
    hostname === undefined
  ) {
    return "unreadable";
  }
  const hostnames = new Set([hostname]);
  for (const key of ["DefaultHostname", "SystemHostname"]) {
    const own = bareHostname(field(script, key));
    if (own !== undefined) hostnames.add(own);
  }
  return { id, name, scriptId, hostnames: [...hostnames] };
}

/** What a pull zone's `EdgeScriptId` holds once its script is deleted. */
const NO_SCRIPT = -1;

/**
 * Whether a pull zone, as read, is the one the script reported and nothing
 * more. The zone must name the script as its own (`EdgeScriptId`), carry the
 * name the script gave, and answer only to hostnames the script itself
 * reports: one system hostname, and beside it nothing but hostnames the API
 * manages. A zone that anyone has added a hostname to, or that another
 * script links, is not removed. The hostnames are counted as the API sent
 * them: an entry of any kind counts.
 *
 * The forms are staging's, recorded on 2026-11-24: a standalone script's zone
 * carries the script's Id, its system hostname is the script's
 * `SystemHostname`, and its one other hostname, managed, is the
 * `DefaultHostname` the script gives for the zone. Deleting the script leaves
 * the zone, with its `EdgeScriptId` set to -1 and nothing else changed. So
 * the tie is checked while the script exists, and `seenLinked` says that it
 * was: only then may a zone that names no script any more be the session's.
 */
export function zoneIsTheSessions(
  zone: unknown,
  linked: LinkedZone,
  seenLinked = false,
): boolean {
  if (numberField(zone, "Id") !== linked.id) return false;
  if (field(zone, "Name") !== linked.name) return false;
  const script = field(zone, "EdgeScriptId");
  if (script !== linked.scriptId && !(seenLinked && script === NO_SCRIPT)) {
    return false;
  }
  const hostnames = field(zone, "Hostnames");
  if (!Array.isArray(hostnames) || hostnames.length === 0) return false;
  const seen = new Set<string>();
  let system = 0;
  for (const entry of hostnames as unknown[]) {
    if (!isRecord(entry)) return false;
    const value = bareHostname(entry.Value);
    if (value === undefined || !linked.hostnames.includes(value)) return false;
    if (seen.has(value)) return false;
    seen.add(value);
    if (entry.IsSystemHostname === true) system += 1;
    else if (entry.IsManagedHostname !== true) return false;
  }
  return system === 1;
}

/**
 * Creates a script with a linked pull zone, which is what `create` asks for
 * by default, reads both, tries the name again, and removes both.
 *
 * The pull zone is the one thing a session removes that the account's owner
 * could miss, so its removal is fenced: the zone's id comes only from this
 * session's own script (its creation's answer, or a read of it), never from
 * a listing or a search of pull zones; and before the delete the zone is
 * read and must be exactly what the script reported (`zoneIsTheSessions`).
 * Anything else is left, and named under NOT REMOVED.
 */
async function creationSession(
  ctx: SessionContext,
  params: SessionParams,
): Promise<void> {
  const name = creationScriptName(params);

  let createdId: number | undefined;
  let secondId: number | undefined;
  /** The one zone the session's script links, once a script answer said so. */
  let zone: LinkedZone | undefined;
  /** The API answered the creation: accepted, it made a script and should have made a zone; refused, it may have made a zone that no script links. */
  let creationAnswered = false;
  /** The API answered the creation with a refusal: no script was made, and none is looked for. */
  let creationRefused = false;
  /** The undo of the script looked through every page and found no script of the name. */
  let noScriptOfTheName = false;
  /** A script of the session may still exist, as far as its cleanup could tell: its zone is then left with it. */
  let scriptLeft = false;
  /** The zone was read while its script existed and found to be the session's, its script named. */
  let zoneSeenLinked = false;
  /** Creations the API accepted with an answer that is not a script of the session's name: what it made is unknown to the cleanup, and is said. */
  const strays: string[] = [];

  // Registered first, so undone last: after the script is gone, and after
  // the script's own undo has read what it linked.
  ctx.track(`the pull zone the API links to "${name}"`, async (raw) => {
    if (zone === undefined) {
      // Nothing was answered and no script exists: there is no zone to speak of.
      if (noScriptOfTheName && !creationAnswered) return 404;
      throw new SessionError(
        `it could not be identified, and nothing was deleted. Look for a pull zone made for the script "${name}"`,
      );
    }
    // Whatever stops the removal, the line names the zone by its id: it is the one thing left that a person has to find.
    const { id } = zone;
    if (scriptLeft) {
      throw new SessionError(
        `pull zone ${id} was not deleted, because a script of the session could not be removed`,
      );
    }
    const read = await raw("GET", `/pullzone/${id}`).catch(() => {
      throw new SessionError(
        `pull zone ${id} could not be read (the request failed), and was not deleted`,
      );
    });
    if (read.status === 404) return 404;
    if (!ok(read)) {
      throw new SessionError(
        `pull zone ${id} could not be read (the API answered ${read.status}), and was not deleted`,
      );
    }
    if (!zoneIsTheSessions(read.body, zone, zoneSeenLinked)) {
      throw new SessionError(
        `pull zone ${zone.id} is not what the script reported (its name, its script, or its hostnames), and was not deleted`,
      );
    }
    const removed = await raw("DELETE", `/pullzone/${id}`).catch(() => {
      throw new SessionError(
        `pull zone ${id} could not be deleted (the request failed)`,
      );
    });
    const { status } = removed;
    if (!((status >= 200 && status < 300) || status === 404)) {
      throw new SessionError(
        `pull zone ${zone.id} could not be deleted (the API answered ${status})`,
      );
    }
    return status;
  });

  // Tracked before it exists. Without an Id the scripts are found by their
  // exact name, which carries the date and eight random digits: every script
  // of that name is this session's, the second creation's included.
  const removeScripts = async (raw: RawSend): Promise<number> => {
    // A creation the API refused made no script: nothing is looked for under the name, and nothing deleted.
    if (creationRefused) return 404;
    const targets = new Set<number>();
    if (createdId !== undefined) targets.add(createdId);
    if (secondId !== undefined) targets.add(secondId);
    // A listing that fails, by its status or as a request, does not stop the scripts known by their id from being removed.
    let listing: number | "unsent" | "unfinished" = "unfinished";
    for (let page = 1; page <= 50; page++) {
      const found = await raw("GET", "/compute/script", {
        query: query(["page", String(page)], ["perPage", "1000"]),
      }).catch(() => undefined);
      if (found === undefined || !ok(found)) {
        listing = found?.status ?? "unsent";
        break;
      }
      for (const script of items(found.body, "Items")) {
        const id = numberField(script, "Id");
        if (script.Name === name && id !== undefined) targets.add(id);
      }
      if (field(found.body, "HasMoreItems") !== true) {
        // Only a listing read to its end says that no script has the name, or that every one was found.
        listing = 200;
        noScriptOfTheName = targets.size === 0;
        break;
      }
    }
    /** Zones a script of the session links beside the one it expects: named, never deleted. */
    const unexpected: number[] = [];
    let status = 404;
    // Until every script is seen gone, one may be left.
    scriptLeft = targets.size > 0;
    for (const target of targets) {
      // Every script is read before it is deleted: afterwards nothing says what it linked.
      const read = await raw("GET", `/compute/script/${target}`);
      if (ok(read)) {
        const linked = linkedZone(read.body, target, name);
        if (linked === "unreadable") {
          throw new SessionError(
            `script ${target} is not a script of the session's name that says which one pull zone it links, and was not deleted`,
          );
        }
        if (linked !== "none") {
          if (zone === undefined) zone = linked;
          else if (linked.id !== zone?.id) unexpected.push(linked.id);
          // The zone names its script only while the script exists: it is looked at now, or it cannot be told later.
          if (linked.id === zone.id && !zoneSeenLinked) {
            const seen = await raw("GET", `/pullzone/${zone.id}`).catch(
              () => undefined,
            );
            zoneSeenLinked =
              seen !== undefined &&
              ok(seen) &&
              zoneIsTheSessions(seen.body, zone);
          }
        }
      } else if (read.status !== 404) {
        return read.status;
      }
      status = (await raw("DELETE", `/compute/script/${target}`)).status;
      if (!((status >= 200 && status < 300) || status === 404)) return status;
    }
    // With the listing unread, a script of the name the session does not know by its id may still be there.
    scriptLeft = listing !== 200;
    if (unexpected.length > 0) {
      throw new SessionError(
        `it was removed, but it also linked pull zone ${unexpected.join(", ")}, which the session did not expect and did not delete`,
      );
    }
    if (listing === "unsent" || listing === "unfinished") {
      throw new SessionError(
        `the scripts of that name could not be listed ${listing === "unsent" ? "(the request failed)" : "to the end (the listing went on past fifty pages)"}, so one may be left`,
      );
    }
    return listing === 200 ? status : listing;
  };

  // Two scripts are made under the name when the API accepts the second, as staging does.
  ctx.track(`Edge Scripts named "${name}", one or two`, async (raw) => {
    // However the removal ends, a creation whose answer was not a script of the session's name is said.
    const stray =
      strays.length === 0
        ? undefined
        : `${strays.join("; ")}. Nothing was deleted for it: look for a script the session did not name`;
    let status: number;
    try {
      status = await removeScripts(raw);
    } catch (cause) {
      if (stray === undefined) throw cause;
      throw new SessionError(
        `${cause instanceof SessionError ? cause.message : "the request failed"}. Also: ${stray}`,
      );
    }
    if (stray === undefined) return status;
    throw new SessionError(
      (status >= 200 && status < 300) || status === 404
        ? stray
        : `the API answered ${status}. Also: ${stray}`,
    );
  });

  // The body the CLI sends for `scripts create <name> --type standalone`.
  const created = await ctx.send(
    "creation/with-pull-zone",
    "POST",
    "/compute/script",
    { body: { Name: name, ScriptType: 1, CreateLinkedPullZone: true } },
  );
  // An answer that is not a script of the session's name gives no id: the cleanup then goes by the name.
  const ownId = (response: RecordedResponse, which: string) => {
    if (!ok(response)) return undefined;
    if (field(response.body, "Name") === name) {
      return numberField(response.body, "Id");
    }
    const id = positiveId(field(response.body, "Id"));
    strays.push(
      `the ${which} creation was accepted with an answer that is not a script of the session's name${id === undefined ? "" : ` (it carries the id ${id}, which the tool has not verified: read that script before deleting it)`}`,
    );
    return undefined;
  };
  createdId = ownId(created, "first");
  creationAnswered = !ctx.dryRun;
  creationRefused = creationAnswered && !ok(created);
  const id = ctx.need<number | string>(
    createdId,
    "the Id of the script it created",
    "{id}",
  );
  const base = `/compute/script/${id}`;

  const read = await ctx.send("creation/get", "GET", base);
  if (!ctx.dryRun) {
    // The read is what the undo trusts; the creation's answer only when the read failed.
    const linked =
      createdId === undefined
        ? "unreadable"
        : linkedZone(ok(read) ? read.body : created.body, createdId, name);
    if (linked === "none" || linked === "unreadable") {
      throw new SessionError(
        "The script's answer does not name the one pull zone it links.",
      );
    }
    zone = linked;
  }
  const zoneId = ctx.need<number | string>(
    zone?.id,
    "the Id of the pull zone the script links",
    "{zone}",
  );
  const fresh = await ctx.send(
    "creation/pullzone/get",
    "GET",
    `/pullzone/${zoneId}`,
  );
  // Looked at while its script exists, which is the only time it names its script.
  zoneSeenLinked =
    zone !== undefined && ok(fresh) && zoneIsTheSessions(fresh.body, zone);
  if (!ctx.dryRun && !zoneSeenLinked) {
    // Stopping here leaves the script in place, so the cleanup can look once more before it deletes it.
    throw new SessionError(
      ok(fresh)
        ? "The pull zone the script links is not the session's own, as read while the script exists."
        : "The pull zone the script links could not be read while the script exists.",
    );
  }

  // The same name again, while the first script holds it. If the API accepts
  // it, the script it made is removed with the first, by its own Id.
  const second = await ctx.send(
    "creation/name-taken",
    "POST",
    "/compute/script",
    { body: { Name: name, ScriptType: 1, CreateLinkedPullZone: false } },
  );
  secondId = ownId(second, "second");

  const deleted = await ctx.send("creation/delete", "DELETE", base);
  // Seen gone: the cleanup no longer needs its id. It still lists the name,
  // for a script the second creation may have made whatever it answered.
  if (ok(deleted)) createdId = undefined;
  // Whether deleting a script takes its pull zone with it.
  await ctx.send(
    "creation/pullzone/get/after-script-delete",
    "GET",
    `/pullzone/${zoneId}`,
  );
}

// ---------------------------------------------------------------------------
// The pull-zone session
// ---------------------------------------------------------------------------

export function derivedHostnames(params: SessionParams): {
  unregistered: string;
  unpointed: string;
  noZone: string;
} {
  const domain = params.domain ?? "{domain}";
  return {
    /** Never added to a zone. */
    unregistered: `cli-conformance-unregistered-${params.suffix}.${domain}`,
    /** Added to the zone, with no DNS record pointing at it. */
    unpointed: `cli-conformance-unpointed-${params.suffix}.${domain}`,
    /** A reserved name: no DNS zone can match it. */
    noZone: `cli-conformance-${params.suffix}.invalid`,
  };
}

async function pullZoneSession(
  ctx: SessionContext,
  params: SessionParams,
): Promise<void> {
  const zoneId = ctx.need<number | string>(
    params.pullZoneId,
    "a pull zone id",
    "{id}",
  );
  const domain = ctx.need(params.domain, "a domain", "{domain}");
  const { unregistered, unpointed, noZone } = derivedHostnames(params);
  const zone = `/pullzone/${zoneId}`;
  const certificate = "/pullzone/loadFreeCertificate";

  const hostnamesOf = (body: unknown) => items(body, "Hostnames");
  // Reads the zone first: a hostname that is not there needs no request, and
  // the answer to removing one that is not there is not known yet.
  const removeHostname = (hostname: string) => async (raw: RawSend) => {
    const current = await raw("GET", zone);
    if (!ok(current)) return current.status;
    const present = hostnamesOf(current.body).some((entry) =>
      sameName(entry.Value, hostname),
    );
    if (!present) return 404;
    const removed = await raw("DELETE", `${zone}/removeHostname`, {
      body: { Hostname: hostname },
    });
    return removed.status;
  };

  const before = await ctx.send("pullzone/get", "GET", zone);
  if (!ctx.dryRun) {
    if (!ok(before)) {
      throw new SessionError(
        `Pull zone ${zoneId} could not be read (the API answered ${before.status}).`,
      );
    }
    const present = hostnamesOf(before.body).some(
      (hostname) =>
        sameName(hostname.Value, domain) ||
        sameName(hostname.Value, unpointed) ||
        sameName(hostname.Value, unregistered),
    );
    if (present) {
      // The session removes the hostname it adds. One that was there before
      // is not its to remove.
      throw new SessionError(
        "The domain is already on the pull zone. Remove it first, or name another.",
      );
    }
  }
  await ctx.send("pullzone/get/rejected-key", "GET", zone, { auth: "invalid" });
  await ctx.send("pullzone/get/missing", "GET", `/pullzone/${MISSING_ID}`);

  // What an interactive `domains add` asks first.
  await ctx.send("dnszone/list", "GET", "/dnszone", {
    query: query(["page", "1"], ["perPage", "1000"]),
  });
  await ctx.send("dnszone/search", "GET", "/dnszone", {
    query: query(["search", domain], ["perPage", "1000"]),
  });
  await ctx.send("dnszone/search/no-match", "GET", "/dnszone", {
    query: query(["search", noZone], ["perPage", "1000"]),
  });

  await ctx.send("certificate/issue/not-on-a-zone", "GET", certificate, {
    query: query(["hostname", unregistered]),
  });

  // Each hostname is tracked before the request that adds it.
  const invalidGone = ctx.track(
    "an invalid hostname, only if the API accepts it",
    removeHostname(SESSION_FAKES.invalidHostname),
  );
  const invalid = await ctx.send(
    "hostname/add/invalid",
    "POST",
    `${zone}/addHostname`,
    { body: { Hostname: SESSION_FAKES.invalidHostname } },
  );
  if (!ctx.dryRun && !ok(invalid)) invalidGone();

  const domainGone = ctx.track(
    `hostname ${domain} on pull zone ${zoneId}`,
    removeHostname(domain),
  );
  const added = await ctx.send("hostname/add", "POST", `${zone}/addHostname`, {
    body: { Hostname: domain },
  });
  if (!ctx.dryRun && !ok(added)) {
    throw new SessionError(
      `The hostname could not be added (the API answered ${added.status}).`,
    );
  }

  const withHostname = await ctx.send(
    "pullzone/get/with-custom-hostname",
    "GET",
    zone,
  );
  const previous =
    hostnamesOf(withHostname.body).find((hostname) =>
      sameName(hostname.Value, domain),
    )?.ForceSSL === true;

  await ctx.send("hostname/add/duplicate", "POST", `${zone}/addHostname`, {
    body: { Hostname: domain },
  });

  // Force SSL, ending on the value the hostname had: on then off, or off then on.
  const forceSsl = async (suffix: string) => {
    for (const value of previous ? [false, true] : [true, false]) {
      await ctx.send(
        `force-ssl/${value ? "on" : "off"}${suffix}`,
        "POST",
        `${zone}/setForceSSL`,
        { body: { Hostname: domain, ForceSSL: value } },
      );
    }
  };
  await forceSsl("");
  await ctx.send(
    "force-ssl/hostname-not-on-the-zone",
    "POST",
    `${zone}/setForceSSL`,
    { body: { Hostname: unregistered, ForceSSL: true } },
  );

  if (params.issue) {
    // The domain points at the zone, so the refusal is recorded on a
    // hostname that does not.
    const unpointedGone = ctx.track(
      `hostname ${unpointed} on pull zone ${zoneId}`,
      removeHostname(unpointed),
    );
    await ctx.send("hostname/add/unpointed", "POST", `${zone}/addHostname`, {
      body: { Hostname: unpointed },
    });
    await ctx.send("certificate/issue/failing", "GET", certificate, {
      query: query(["hostname", unpointed]),
    });
    const removedUnpointed = await ctx.send(
      "hostname/remove/unpointed",
      "DELETE",
      `${zone}/removeHostname`,
      { body: { Hostname: unpointed } },
    );
    if (ok(removedUnpointed)) unpointedGone();

    await ctx.send("certificate/issue/success", "GET", certificate, {
      query: query(["hostname", domain]),
    });
    await ctx.send("pullzone/get/with-certificate", "GET", zone);
    await forceSsl("/with-certificate");
  } else {
    await ctx.send("certificate/issue/failing", "GET", certificate, {
      query: query(["hostname", domain]),
    });
  }

  const removed = await ctx.send(
    "hostname/remove",
    "DELETE",
    `${zone}/removeHostname`,
    { body: { Hostname: domain } },
  );
  if (ok(removed)) domainGone();
  await ctx.send("hostname/remove/again", "DELETE", `${zone}/removeHostname`, {
    body: { Hostname: domain },
  });
  await ctx.send("pullzone/get/after-remove", "GET", zone);
}

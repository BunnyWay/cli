/**
 * Record real API answers for the contract tests and replayed scenarios.
 *
 *   pnpm record
 *
 * Sends a fixed list of GETs across the core, compute and database APIs,
 * chaining ids from each list to its `get`, and writes one scrubbed
 * cassette per request to `packages/catalogue/test/recordings`.
 *
 * Safety:
 * - GETs only. Every step names a GET command, and the transport refuses
 *   any other method before it's sent.
 * - The key comes from BUNNYNET_API_KEY or `~/.config/bunnynet.json`
 *   (`profiles.default.api_key`). It is never printed or written: each
 *   cassette is scrubbed, then checked for the key and anything that still
 *   looks like a secret, and nothing is written if a check fails.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { clientLayer, execute, findCommand } from "../src/index.ts";
import {
  type Cassette,
  cassetteFile,
  leftoverSecrets,
  RECORDINGS_DIR,
  SCRUBBED,
  scrubCassettes,
} from "../src/testing/index.ts";

const LIST_LIMIT = 3;

const apiKey = (() => {
  if (process.env.BUNNYNET_API_KEY) return process.env.BUNNYNET_API_KEY;
  try {
    const config = JSON.parse(readFileSync(join(homedir(), ".config", "bunnynet.json"), "utf8"));
    const key = config?.profiles?.default?.api_key;
    if (typeof key === "string" && key !== "") return key;
  } catch {}
  console.error("No API key: set BUNNYNET_API_KEY or log in with the bunny CLI.");
  process.exit(1);
})();

interface Interaction {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly status: number;
  readonly text: string;
}

const captured: Interaction[] = [];

/** Fetch, refusing anything but GET, keeping each answer's text. */
const recordingTransport = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (inner) =>
    HttpClient.make((request, url) =>
      Effect.gen(function* () {
        if (request.method !== "GET") {
          return yield* Effect.die(
            new Error(`Refusing ${request.method} ${url.pathname}: the recorder only sends GETs`),
          );
        }
        const response = yield* inner.execute(request);
        const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        captured.push({
          method: request.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          status: response.status,
          text,
        });
        const empty = text === "" || response.status === 204 || response.status === 304;

        return HttpClientResponse.fromWeb(
          request,
          new Response(empty ? null : text, {
            status: response.status,
            headers: response.headers as Record<string, string>,
          }),
        );
      }),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

const clients = clientLayer(apiKey, { http: recordingTransport });
const today = new Date().toISOString().slice(0, 10);
const cassettes: Cassette[] = [];
const report: string[] = [];

const parse = (text: string): { body: unknown; json: boolean } => {
  if (text === "") return { body: null, json: true };
  try {
    return { body: JSON.parse(text), json: true };
  } catch {
    return { body: text, json: false };
  }
};

/** The items of a list answer: a plain array, or a page's `Items`/`items`/first array. */
const itemsOf = (body: unknown): ReadonlyArray<Record<string, unknown>> => {
  if (Array.isArray(body)) return body;
  if (typeof body !== "object" || body === null) return [];
  const record = body as Record<string, unknown>;
  const list = record.Items ?? record.items ?? Object.values(record).find(Array.isArray);

  return Array.isArray(list) ? list : [];
};

/** Keep a long list short: the first few items, noting how many there were. */
const truncate = (body: unknown): { body: unknown; truncated?: { at: string; from: number } } => {
  if (Array.isArray(body)) {
    return body.length > LIST_LIMIT
      ? { body: body.slice(0, LIST_LIMIT), truncated: { at: "", from: body.length } }
      : { body };
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const key = ["Items", "items", ...Object.keys(record)].find((name) => Array.isArray(record[name]));
    const list = key ? (record[key] as ReadonlyArray<unknown>) : undefined;
    if (key && list && list.length > LIST_LIMIT) {
      return { body: { ...record, [key]: list.slice(0, LIST_LIMIT) }, truncated: { at: key, from: list.length } };
    }
  }

  return { body };
};

/** Run one GET command and record what came back. Returns the parsed body, whatever the client made of it. */
const call = (id: string, params: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const command = findCommand(id);
    if (!command) return yield* Effect.die(new Error(`No command ${id}`));
    if (command.method !== "GET") return yield* Effect.die(new Error(`${id} is ${command.method}: GETs only`));
    const before = captured.length;
    const exit = yield* Effect.exit(execute(command, { params }).pipe(Effect.provide(clients)));
    const sent = captured.slice(before);
    const last = sent.at(-1);
    const outcome = Exit.isSuccess(exit)
      ? "decoded"
      : `${(exit.cause.reasons[0] as { error?: { _tag?: string } } | undefined)?.error?._tag ?? "failed"}`;
    report.push(`${id.padEnd(48)} ${last ? last.status : "-"}  ${outcome}`);
    for (const interaction of sent) {
      const { body, json } = parse(interaction.text);
      const cut = json ? truncate(body) : { body };
      cassettes.push({
        command: id,
        operationId: command.operationId,
        client: command.client as Cassette["client"],
        request: {
          method: "GET",
          path: interaction.path,
          ...(Object.keys(interaction.query).length > 0 ? { query: interaction.query } : {}),
        },
        response: { status: interaction.status, body: cut.body, json },
        recordedAt: today,
        ...(cut.truncated ? { truncated: cut.truncated } : {}),
      });
    }

    return last && last.status < 300 ? parse(last.text).body : undefined;
  });

const idOf = (item: Record<string, unknown> | undefined, key = "Id") => item?.[key];

const program = Effect.gen(function* () {
  // Reference data.
  yield* call("regions.list");
  yield* call("storage.regions");
  yield* call("stream.libraries.languages");

  // Pull zones.
  const pullZones = itemsOf(yield* call("pullzones.list"));
  yield* call("pullzones.count");
  yield* call("pullzones.tags.list-all");
  const pullZone = idOf(pullZones[0]);
  if (pullZone !== undefined) {
    yield* call("pullzones.get", { id: pullZone });
    yield* call("pullzones.tags.list", { id: pullZone });
  }

  // Storage zones: one that a pull zone serves, if there is one.
  const storageZones = itemsOf(yield* call("storage.zones.list"));
  const served =
    storageZones.find((zone) => Array.isArray(zone.PullZones) && zone.PullZones.length > 0) ?? storageZones[0];
  if (idOf(served) !== undefined) yield* call("storage.zones.get", { id: idOf(served) });

  // DNS.
  const dnsZones = itemsOf(yield* call("dns.zones.list"));
  const dnsZone = idOf(dnsZones[0]);
  if (dnsZone !== undefined) {
    yield* call("dns.zones.get", { id: dnsZone });
    yield* call("dns.records.list", { zoneId: dnsZone, perPage: 5 });
  }

  // Edge Scripts: one with a linked pull zone, for `scripts status`.
  const scripts = itemsOf(yield* call("scripts.list", { includeLinkedPullzones: true }));
  const linked =
    scripts.find((script) => Array.isArray(script.LinkedPullZones) && script.LinkedPullZones.length > 0) ?? scripts[0];
  const script = idOf(linked);
  if (script !== undefined) {
    const detail = (yield* call("scripts.get", { id: script })) as Record<string, unknown> | undefined;
    yield* call("scripts.secrets.list", { id: script });
    yield* call("scripts.releases.active", { id: script });
    yield* call("scripts.releases.list", { id: script, perPage: 5 });
    const zones = (detail?.LinkedPullZones ?? []) as ReadonlyArray<Record<string, unknown>>;
    const zone = idOf(zones[0]);
    if (zone !== undefined && zone !== pullZone) yield* call("pullzones.get", { id: zone });
  }

  // Stream: a library and the pull zone behind it, for its token security settings.
  const libraries = itemsOf(yield* call("stream.libraries.list"));
  const library = idOf(libraries[0]);
  if (library !== undefined) {
    const detail = (yield* call("stream.libraries.get", { id: library })) as Record<string, unknown> | undefined;
    const zone = detail?.PullZoneId;
    if (zone !== undefined && zone !== pullZone) yield* call("pullzones.get", { id: zone });
  }

  // Load balancers.
  const balancers = itemsOf(yield* call("load-balancers.list"));
  const balancer = idOf(balancers[0]);
  if (balancer !== undefined) yield* call("load-balancers.get", { loadBalancerId: balancer });

  // Databases.
  yield* call("db.regions");
  yield* call("db.limits");
  yield* call("db.active-usage");
  const databases = itemsOf(yield* call("db.list", { page: 1, perPage: 5 }));
  const database = idOf(databases[0], "id") ?? idOf(databases[0]);
  if (database !== undefined) yield* call("db.get", { db_id: database });
});

await Effect.runPromise(program);

const scrubbed = scrubCassettes(cassettes, [apiKey]);
const problems = scrubbed.flatMap((cassette) => {
  const text = JSON.stringify(cassette);
  const found = [...leftoverSecrets(cassette), ...(text.includes(apiKey) ? ["the API key"] : [])];

  return found.length > 0 ? [`${cassette.command}: ${found.join(", ")}`] : [];
});
if (problems.length > 0) {
  console.error(`Nothing written: these still look like secrets after scrubbing:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}

mkdirSync(RECORDINGS_DIR, { recursive: true });
for (const file of readdirSync(RECORDINGS_DIR)) if (file.endsWith(".json")) rmSync(join(RECORDINGS_DIR, file));
const written = new Set<string>();
for (const cassette of scrubbed) {
  const file = cassetteFile(cassette);
  if (written.has(file)) continue;
  written.add(file);
  writeFileSync(join(RECORDINGS_DIR, file), `${JSON.stringify(cassette, null, 2)}\n`);
}

console.log(report.join("\n"));
console.log(`\n${written.size} recordings in ${RECORDINGS_DIR} (secrets replaced with ${SCRUBBED}).`);

/**
 * Runs a recording session against the fake API and compares what the fake
 * answered with what the real API answered.
 *
 * The session code builds the requests, so the fake is asked what the API was
 * asked, in the same order, on a state the earlier requests of the session
 * built: a script it created, variables it set, a hostname it added.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createFakeApi,
  type FakeApi,
  type FakeState,
  FROM_SPEC,
  IDS,
  seedState,
} from "@bunny.net/scripting/testing";
import { ROUTE_NAMES, routeName } from "./routes.ts";
import { sanitiseCapture } from "./sanitise.ts";
import {
  derivedHostnames,
  type RunResult,
  runSession,
  type SessionParams,
  type Transport,
} from "./sessions.ts";
import {
  compareRequests,
  compareResponses,
  countOmittedKeys,
  countUnsentShapes,
} from "./shape.ts";
import {
  type Fixture,
  type FixtureExchange,
  isRecord,
  type SessionName,
  type SessionOptions,
} from "./types.ts";

/** Plainly fake; the fake API is told to accept it. */
export const REPLAY_KEY = "fake-conformance-replay-key";
const REPLAY_URL = "http://fake-api.test";
const REPLAY_DOMAIN = "conformance.example.com";

/**
 * Exchanges where the fake serves fewer keys than the API, on purpose. For
 * these, every key the fake sends must be recorded with the same kind; the
 * recorded keys the fake omits are counted, not failed.
 */
export const SUBSET_LABELS: Readonly<Record<string, string>> = {
  "pullzone/get":
    "a pull zone has about 166 properties; the fake serves the ones the commands read",
  "pullzone/get/with-custom-hostname": "as pullzone/get",
  "pullzone/get/with-certificate": "as pullzone/get",
  "pullzone/get/after-remove": "as pullzone/get",
  "creation/pullzone/get": "as pullzone/get",
  "creation/pullzone/get/after-script-delete": "as pullzone/get",
  "dnszone/list": "the fake's DNS zone holds Id and Domain only",
  "dnszone/search": "as dnszone/list",
};

/**
 * Exchanges whose list holds what the recorded account held. Every element
 * the fake sends must match a recorded one; the recorded shapes the fake does
 * not send are counted, not failed.
 */
export const ACCOUNT_LABELS: Readonly<Record<string, string>> = {
  "scripts/list":
    "the listing of the recorded account; the replay's account holds the session's script alone",
};

/**
 * The account a replay starts on: the seeded one without its scripts. The
 * seeded scripts carry forms the API was not seen to send, on purpose (see
 * `seed.ts`), so a listing that held them would not be the handler's work.
 */
export function replayState(): FakeState {
  const state = seedState();
  state.scripts.clear();
  return state;
}

export function replayParams(
  session: SessionName,
  options: SessionOptions,
): SessionParams {
  return {
    suffix: "replay",
    today: "2026-03-05",
    unknownUuid: "no-such-release",
    pullZoneId: session === "pullzone" ? IDS.strayZone : undefined,
    domain: session === "pullzone" ? REPLAY_DOMAIN : undefined,
    issue: options.issue,
  };
}

export interface Replay {
  fake: FakeApi;
  result: RunResult;
  fixture: Fixture;
}

/**
 * State the session cannot build for itself, because the commands have no
 * call that makes it: the account's DNS zones.
 */
export interface ReplaySeed {
  /** A DNS zone the search for the domain finds. */
  matchingDnsZone: boolean;
  /** A DNS zone the search does not find. */
  otherDnsZone: boolean;
}

function itemCount(fixture: Fixture, label: string): number {
  const body = fixture.exchanges.find((exchange) => exchange.label === label)
    ?.response.body;
  const list = isRecord(body) ? body.Items : undefined;
  return Array.isArray(list) ? list.length : 0;
}

/** The DNS zones a fixture was recorded with: some, none, one that matched. */
export function seedFor(fixture: Fixture): ReplaySeed {
  const matching = itemCount(fixture, "dnszone/search") > 0;
  return {
    matchingDnsZone: matching,
    otherDnsZone: !matching && itemCount(fixture, "dnszone/list") > 0,
  };
}

/** Run a session on a fresh fake, and sanitise what it answered like a recording. */
export async function replayOnFake(
  session: SessionName,
  options: SessionOptions,
  wrap: (transport: Transport) => Transport = (transport) => transport,
  seed: ReplaySeed = { matchingDnsZone: false, otherDnsZone: false },
): Promise<Replay> {
  const fake = createFakeApi({
    state: replayState(),
    validKeys: [REPLAY_KEY],
  });
  const params = replayParams(session, options);
  if (seed.matchingDnsZone) {
    fake.state.dnsZones.push({ Id: 7001, Domain: REPLAY_DOMAIN });
  }
  if (seed.otherDnsZone) {
    // A zone for a parent of the session's domain, as on staging's account when the session was recorded there: the search for the domain itself found none.
    fake.state.dnsZones.push({ Id: 7002, Domain: "example.com" });
  }
  if (session === "pullzone") {
    // The hostname whose DNS does not point: the domain itself, or, when a
    // certificate is issued for the domain, the extra hostname.
    const refused = options.issue
      ? derivedHostnames(params).unpointed
      : REPLAY_DOMAIN;
    fake.state.certificateRefused.add(refused);
  }
  const result = await runSession({
    session,
    params,
    transport: wrap(fake.handle),
    baseUrl: REPLAY_URL,
    key: REPLAY_KEY,
    dryRun: false,
    settleMs: 0,
  });
  return { fake, result, fixture: sanitiseCapture(result.capture).fixture };
}

/** The labels of every step a session can take, from a dry run. */
export async function sessionLabels(session: SessionName): Promise<string[]> {
  const labels = new Set<string>();
  for (const issue of [false, true]) {
    const { plan } = await runSession({
      session,
      params: replayParams(session, { issue }),
      transport: () => {
        throw new Error("A dry run sends nothing.");
      },
      baseUrl: REPLAY_URL,
      key: "",
      dryRun: true,
    });
    for (const line of plan) {
      const label = line.split(" ")[0];
      if (label && !line.startsWith("  note:")) labels.add(label);
    }
  }
  return [...labels];
}

export interface Comparison {
  /** One line per difference; empty when the fake conforms. */
  mismatches: string[];
  /** For `SUBSET_LABELS`: how many recorded keys the fake does not serve. */
  omitted: Array<{ label: string; keys: number }>;
  /** For `ACCOUNT_LABELS`: how many recorded elements nothing the fake sent matches. */
  unsent: Array<{ label: string; shapes: number }>;
}

function routeOf(exchange: FixtureExchange): string {
  return routeName(exchange.request.method, exchange.request.path);
}

/** Compare a committed fixture with the fake's answers to the same session. */
export function compareFixture(
  recorded: Fixture,
  replayed: Fixture,
): Comparison {
  const mismatches: string[] = [];
  const omitted: Comparison["omitted"] = [];
  const unsent: Comparison["unsent"] = [];
  const byLabel = new Map(
    replayed.exchanges.map((exchange) => [exchange.label, exchange]),
  );
  const seen = new Set<string>();
  for (const exchange of recorded.exchanges) {
    const where = `${exchange.label} (${routeOf(exchange)})`;
    if (seen.has(exchange.label)) {
      mismatches.push(`${where}: the label is in the fixture twice`);
      continue;
    }
    seen.add(exchange.label);
    if (exchange.source !== "recording" && exchange.source !== "spec") {
      mismatches.push(`${where}: source is neither "recording" nor "spec"`);
    }
    const actual = byLabel.get(exchange.label);
    if (!actual) {
      mismatches.push(
        `${where}: the session has no step with this label, so the fake cannot be asked`,
      );
      continue;
    }
    const subset = exchange.label in SUBSET_LABELS;
    const account = exchange.label in ACCOUNT_LABELS;
    const lines = [
      ...compareRequests(exchange.request, actual.request),
      ...compareResponses(exchange.response, actual.response, {
        subset,
        account,
      }),
    ];
    mismatches.push(...lines.map((line) => `${where}: ${line}`));
    if (subset) {
      omitted.push({
        label: exchange.label,
        keys: countOmittedKeys(exchange.response.body, actual.response.body),
      });
    }
    if (account) {
      const items = (body: unknown) =>
        isRecord(body) ? body.Items : undefined;
      unsent.push({
        label: exchange.label,
        shapes: countUnsentShapes(
          items(exchange.response.body),
          items(actual.response.body),
        ),
      });
    }
  }
  return { mismatches, omitted, unsent };
}

export const FIXTURES_DIRECTORY = join(import.meta.dir, "fixtures");

export async function committedFixtures(
  directory: string = FIXTURES_DIRECTORY,
): Promise<Array<{ file: string; fixture: Fixture }>> {
  if (!existsSync(directory)) return [];
  const files = [...new Bun.Glob("*.json").scanSync({ cwd: directory })].sort();
  return Promise.all(
    files.map(async (file) => ({
      file,
      fixture: (await Bun.file(join(directory, file)).json()) as Fixture,
    })),
  );
}

export interface RouteReport {
  /** Routes with at least one recorded exchange. */
  tied: string[];
  /** Routes whose replies are still written from the spec. */
  fromSpec: string[];
  /** Tied routes the fake still lists in `FROM_SPEC`: the list needs editing. */
  stale: string[];
}

export function routeReport(
  fixtures: ReadonlyArray<Fixture>,
  fromSpec: ReadonlyArray<string> = FROM_SPEC,
): RouteReport {
  const tied = new Set<string>();
  for (const fixture of fixtures) {
    for (const exchange of fixture.exchanges) {
      if (exchange.source === "recording") tied.add(routeOf(exchange));
    }
  }
  const all = new Set([...fromSpec, ...ROUTE_NAMES, ...tied]);
  return {
    tied: [...tied].sort(),
    fromSpec: [...all].filter((route) => !tied.has(route)).sort(),
    stale: fromSpec.filter((route) => tied.has(route)).sort(),
  };
}

export function renderRouteReport(report: RouteReport): string {
  const lines = [
    `conformance: ${report.tied.length} routes tied to a recording, ${report.fromSpec.length} from the spec`,
  ];
  if (report.tied.length > 0) {
    lines.push("  tied to a recording:");
    lines.push(...report.tied.map((route) => `    ${route}`));
  }
  if (report.fromSpec.length > 0) {
    lines.push("  from the spec:");
    lines.push(...report.fromSpec.map((route) => `    ${route}`));
  }
  if (report.stale.length > 0) {
    lines.push("  tied, and still listed in FROM_SPEC (remove them there):");
    lines.push(...report.stale.map((route) => `    ${route}`));
  }
  return lines.join("\n");
}

/** The fake's state as plain data, without the id counter, to compare before and after. */
export function snapshot(state: FakeState): unknown {
  return JSON.parse(
    JSON.stringify({
      scripts: [...state.scripts.entries()],
      pullZones: [...state.pullZones.entries()],
      dnsZones: state.dnsZones,
    }),
  );
}

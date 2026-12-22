/**
 * Contract tests: every recorded answer from the real API (`pnpm record`)
 * must decode with the generated client's Schema for its operation. A
 * mismatch is spec drift. Known drift is allowed only through
 * `test/drift-allowlist.json`, with a reason, so new drift fails and old
 * drift stays visible. See docs/contract-tests.md.
 */
import { readFileSync } from "node:fs";
import { Effect, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { run } from "./api.ts";
import { ScriptId } from "./generated/ids.ts";
import { Catalogue } from "./index.ts";
import {
  type AllowedDrift,
  apiReplay,
  type Cassette,
  checkCassette,
  describeDrift,
  leftoverSecrets,
  loadCassettes,
  scrubCassettes,
} from "./testing/index.ts";

const cassettes = loadCassettes();
const allowlist = JSON.parse(
  readFileSync(new URL("../test/drift-allowlist.json", import.meta.url), "utf8"),
) as ReadonlyArray<AllowedDrift>;

const allowed = (cassette: Cassette, path: string) =>
  allowlist.some((entry) => entry.command === cassette.command && entry.path === path);

const label = (cassette: Cassette) => `${cassette.command} ${cassette.request.path}`;

describe("recorded answers match the spec", () => {
  test("there are recordings", () => {
    expect(cassettes.length).toBeGreaterThan(0);
  });

  test.each(cassettes.map((cassette) => [label(cassette), cassette] as const))("%s", (_, cassette) => {
    const unexpected = checkCassette(cassette).drift.filter((mismatch) => !allowed(cassette, mismatch.path));
    if (unexpected.length > 0) expect.fail(describeDrift(cassette, unexpected));
  });

  test("every allowlist entry has a reason and still happens", () => {
    const stale = allowlist.filter((entry) => {
      const recorded = cassettes.filter((cassette) => cassette.command === entry.command);

      return (
        entry.reason.trim() === "" ||
        (recorded.length > 0 &&
          !recorded.some((cassette) => checkCassette(cassette).drift.some((mismatch) => mismatch.path === entry.path)))
      );
    });
    expect(stale, "Remove these from test/drift-allowlist.json: the API now matches the spec").toEqual([]);
  });

  test("undeclared fields (a report, not a failure)", () => {
    const byCommand = new Map<string, Set<string>>();
    for (const cassette of cassettes) {
      const fields = checkCassette(cassette).undeclared.map((path) => path.replace(/^\[\]\./, ""));
      if (fields.length === 0) continue;
      const set = byCommand.get(cassette.command) ?? new Set();
      for (const field of fields) set.add(field);
      byCommand.set(cassette.command, set);
    }
    if (byCommand.size > 0) {
      console.info(
        [
          "Fields the API sends that the spec doesn't declare (the client drops them):",
          ...[...byCommand].map(([command, fields]) => `  ${command}: ${[...fields].sort().join(", ")}`),
        ].join("\n"),
      );
    }
  });

  test("recordings hold nothing that looks like a secret", () => {
    const found = cassettes.flatMap((cassette) =>
      leftoverSecrets(cassette).map((what) => `${cassette.command}: ${what}`),
    );
    expect(found).toEqual([]);
  });
});

/** One request and answer of a recorded session (`test/sessions/`): shapes only, every value a stand-in. */
interface Exchange {
  readonly label: string;
  readonly request: { readonly method: string; readonly path: string };
  readonly response: { readonly status: number; readonly bodyKind: string; readonly body: unknown };
}

/** The exchange as a cassette, its command found by method and route. */
const sessionCassette = ({ label, request, response }: Exchange): Cassette => {
  const route = (path: string) => path.replace(/\{\w+\}/g, "{}");
  const command = Catalogue.commands.find(
    (each) => each.method === request.method && route(each.httpPath) === route(request.path),
  );
  if (!command) throw new Error(`${label}: no command for ${request.method} ${request.path}`);
  const json = response.bodyKind === "json";
  return {
    command: command.id,
    operationId: command.operationId,
    client: request.path.startsWith("/compute/") ? "compute" : "core",
    // A cassette is a GET by type, since that's all the recorder sends; the checker only prints it.
    request: { method: request.method as "GET", path: request.path },
    response: { status: response.status, json, body: json ? response.body : undefined },
    recordedAt: "2026-11-25",
  };
};

describe("recorded sessions, writes included, match the spec", () => {
  // A refusal isn't checked: any status from 400 up is `ApiRejected`, declared or not.
  const answered = ["script", "creation", "pullzone"].flatMap((session) => {
    const file = new URL(`../test/sessions/${session}.json`, import.meta.url);
    const { exchanges } = JSON.parse(readFileSync(file, "utf8")) as { readonly exchanges: ReadonlyArray<Exchange> };
    return exchanges.filter(({ response }) => response.status < 400).map((each) => [each.label, each] as const);
  });

  test.each(answered)("%s", (_, exchange) => {
    const cassette = sessionCassette(exchange);
    const { drift } = checkCassette(cassette);
    if (drift.length > 0) expect.fail(describeDrift(cassette, drift));
  });
});

describe("replay", () => {
  test("the Api port answers from recordings, decoded by the client", async () => {
    const recorded = cassettes.find((cassette) => cassette.command === "scripts.get");
    if (!recorded) return expect.fail("No scripts.get recording");
    const id = Schema.decodeUnknownSync(ScriptId)(Number(recorded.request.path.split("/").at(-1)));
    const script = await Effect.runPromise(
      run("scripts.get", { params: { id } }).pipe(Effect.provide(apiReplay(cassettes))),
    );
    expect(script).toMatchObject({ Id: id });
  });

  test("a request with no recording is a defect, not a network call", async () => {
    const exit = await Effect.runPromiseExit(
      run("scripts.get", { params: { id: Schema.decodeUnknownSync(ScriptId)(1) } }).pipe(Effect.provide(apiReplay([]))),
    );
    expect(exit._tag).toBe("Failure");
  });
});

describe("the checker", () => {
  const base: Cassette = {
    command: "pullzones.get",
    operationId: "PullZonePublic_Index",
    client: "core",
    request: { method: "GET", path: "/pullzone/1" },
    response: { status: 200, json: true, body: { Id: 1, Name: "a" } },
    recordedAt: "2026-12-16",
  };
  const answering = (status: number, body: unknown): Cassette => ({
    ...base,
    response: { status, json: true, body },
  });

  test("a body that fits: no drift", () => {
    expect(checkCassette(base)).toEqual({ drift: [], undeclared: [] });
  });

  test("drift names each field, with array indexes folded", () => {
    const { drift } = checkCassette(answering(200, { Id: "1", Hostnames: [{ Id: 1, Value: 5 }] }));
    expect(drift).toEqual([
      { path: "Id", message: "Expected number | undefined, got string" },
      { path: "Hostnames[].Value", message: "Expected string | null | undefined, got number" },
    ]);
  });

  test("a status the spec doesn't declare is drift", () => {
    expect(checkCassette(answering(202, {})).drift).toEqual([
      { path: "", message: "status 202 isn't declared for PullZonePublic_Index" },
    ]);
  });

  test("a body where the spec declares none is drift (POST /pullzone)", () => {
    const created: Cassette = {
      ...base,
      command: "pullzones.create",
      operationId: "PullZonePublic_Add",
      request: { method: "GET", path: "/pullzone" },
      response: { status: 201, json: true, body: { Id: 7 } },
    };
    expect(checkCassette(created).drift).toHaveLength(1);
  });

  test("fields the spec doesn't declare are listed, not failed", () => {
    expect(checkCassette(answering(200, { Id: 1, Brand: { New: true } }))).toEqual({
      drift: [],
      undeclared: ["Brand"],
    });
  });

  test("scrubbing: secrets, emails and account names, consistently across answers", () => {
    const [zone, script] = scrubCassettes(
      [
        answering(200, {
          Id: 1,
          Name: "acme-shop",
          Hostnames: [{ Value: "acme-shop.b-cdn.net" }, { Value: "cdn.acme.com" }],
          ZoneSecurityKey: "zsk",
          Contact: "ops@acme.com",
        }),
        {
          ...base,
          command: "scripts.get",
          response: {
            status: 200,
            json: true,
            body: { Name: "api", LinkedPullZones: [{ PullZoneName: "acme-shop" }], DeploymentKey: "dk" },
          },
        },
      ],
      ["the-api-key-value"],
    );
    expect(zone?.response.body).toEqual({
      Id: 1,
      Name: "pullzone-1",
      Hostnames: [{ Value: "pullzone-1.b-cdn.net" }, { Value: "host-1.example.com" }],
      ZoneSecurityKey: "<scrubbed>",
      Contact: "user@example.com",
    });
    expect(script?.response.body).toEqual({
      Name: "script-1",
      LinkedPullZones: [{ PullZoneName: "pullzone-1" }],
      DeploymentKey: "<scrubbed>",
    });
  });
});

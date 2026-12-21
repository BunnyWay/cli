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

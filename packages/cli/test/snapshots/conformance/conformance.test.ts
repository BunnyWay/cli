import { describe, expect, test } from "bun:test";
import { createFakeApi, FROM_SPEC } from "@bunny.net/scripting/testing";
import {
  ACCOUNT_LABELS,
  committedFixtures,
  compareFixture,
  renderRouteReport,
  replayOnFake,
  replayState,
  routeReport,
  SUBSET_LABELS,
  seedFor,
  sessionLabels,
  snapshot,
} from "./replay.ts";
import { ROUTE_NAMES, routeName } from "./routes.ts";
import { scanText } from "./scan.ts";
import type { Transport } from "./sessions.ts";
import { compareResponses, compareValues } from "./shape.ts";
import {
  type Fixture,
  type RecordedResponse,
  SESSION_NAMES,
  type SessionName,
} from "./types.ts";

/** The fewest exchanges each run records on the fake: a session that lost steps fails here. */
const FLOOR: Record<string, number> = {
  script: 50,
  creation: 6,
  pullzone: 18,
  "pullzone with --issue": 24,
};

const RUNS: Array<[SessionName, boolean]> = [
  ["script", false],
  ["creation", false],
  ["pullzone", false],
  ["pullzone", true],
];

function response(body: unknown, status = 200): RecordedResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    bodyKind: "json",
    body,
  };
}

describe("committed fixtures against the fake API", () => {
  test("every recorded exchange gets the same answer from the fake", async () => {
    const fixtures = await committedFixtures();
    const mismatches: string[] = [];
    const notes: string[] = [];
    for (const { file, fixture } of fixtures) {
      expect([file, SESSION_NAMES.includes(fixture.session)]).toEqual([
        file,
        true,
      ]);
      const replayed = await replayOnFake(
        fixture.session,
        fixture.options,
        undefined,
        seedFor(fixture),
      );
      // The fake must let the session run to its end, or nothing after the
      // failing step was compared.
      expect([file, replayed.result.error?.message]).toEqual([file, undefined]);
      const comparison = compareFixture(fixture, replayed.fixture);
      mismatches.push(
        ...comparison.mismatches.map((line) => `${file}: ${line}`),
      );
      for (const { label, keys } of comparison.omitted) {
        notes.push(
          `  ${file} ${label}: ${keys} recorded keys the fake does not serve (${SUBSET_LABELS[label]})`,
        );
      }
      for (const { label, shapes } of comparison.unsent) {
        notes.push(
          `  ${file} ${label}: ${shapes} recorded shapes the fake does not send (${ACCOUNT_LABELS[label]})`,
        );
      }
      const recorded = new Set(fixture.exchanges.map((entry) => entry.label));
      const missing = (await sessionLabels(fixture.session)).filter(
        (label) => !recorded.has(label),
      );
      if (missing.length > 0) {
        notes.push(
          `  ${file}: session steps with no exchange in the fixture: ${missing.join(", ")}`,
        );
      }
    }

    const report = routeReport(fixtures.map((entry) => entry.fixture));
    console.log([renderRouteReport(report), ...notes].join("\n"));

    expect(mismatches).toEqual([]);
    // A route a fixture ties is no longer "from the spec": the fake's list must lose it.
    expect(report.stale).toEqual([]);
    // Every route is in exactly one of the two lists.
    expect([...report.tied, ...report.fromSpec].sort()).toEqual(
      [...new Set([...FROM_SPEC, ...ROUTE_NAMES, ...report.tied])].sort(),
    );
    if (fixtures.length === 0) {
      expect(report.tied).toEqual([]);
      expect(report.fromSpec).toEqual([...ROUTE_NAMES].sort());
    }
  });

  test("the route table and the fake's list name the same routes", () => {
    // A route added to the fake without a line in routes.ts could never be
    // tied to a recording: the sanitiser would refuse its path.
    expect(
      [...FROM_SPEC].filter((route) => !ROUTE_NAMES.includes(route)),
    ).toEqual([]);
  });
});

describe("the sessions, run against the fake API", () => {
  for (const [session, issue] of RUNS) {
    const name = `${session}${issue ? " with --issue" : ""}`;

    test(`${name}: runs to its end and leaves the account as it found it`, async () => {
      const before = snapshot(replayState());
      const { fake, result } = await replayOnFake(session, { issue });
      expect(result.error).toBeUndefined();
      expect(result.leftBehind).toEqual([]);
      expect(result.capture.complete).toBe(true);
      expect(snapshot(fake.state)).toEqual(before);
      // A request the fake has no route for would be compared against a 501.
      expect(fake.log.filter((entry) => !entry.handled)).toEqual([]);
    });

    test(`${name}: the fake conforms to its own recording`, async () => {
      const first = await replayOnFake(session, { issue });
      const second = await replayOnFake(session, { issue });
      expect(first.fixture.exchanges.length).toBeGreaterThanOrEqual(
        FLOOR[name] ?? Number.POSITIVE_INFINITY,
      );
      expect(compareFixture(first.fixture, second.fixture).mismatches).toEqual(
        [],
      );
    });

    test(`${name}: a recording that differs from the fake fails`, async () => {
      const { fixture } = await replayOnFake(session, { issue });
      const replayed = (await replayOnFake(session, { issue })).fixture;
      // The first exchange with a JSON object: plant one mismatch of each sort.
      const index = fixture.exchanges.findIndex(
        (entry) =>
          entry.response.bodyKind === "json" &&
          entry.response.status === 200 &&
          !(entry.label in SUBSET_LABELS),
      );
      expect(index).toBeGreaterThan(-1);
      const target = fixture.exchanges[index]!;
      const where = `${target.label} (${routeName(target.request.method, target.request.path)})`;

      const withStatus = structuredClone(fixture);
      withStatus.exchanges[index]!.response.status = 204;
      expect(compareFixture(withStatus, replayed).mismatches).toEqual([
        `${where}: status: recorded 204, the fake sends 200`,
      ]);

      const withKey = structuredClone(fixture);
      const withKeyBody = withKey.exchanges[index]!.response.body;
      (withKeyBody as Record<string, unknown>).RecordedOnly = 1;
      expect(compareFixture(withKey, replayed).mismatches).toEqual([
        `${where}: body.RecordedOnly: recorded, missing from the fake`,
      ]);

      const renamed = structuredClone(fixture);
      renamed.exchanges[index]!.label = "no/such/step";
      expect(compareFixture(renamed, replayed).mismatches).toEqual([
        `no/such/step (${routeName(target.request.method, target.request.path)}): the session has no step with this label, so the fake cannot be asked`,
      ]);

      const withQuery = structuredClone(fixture);
      withQuery.exchanges[index]!.request.query.push({
        name: "page",
        value: "7",
      });
      expect(
        compareFixture(withQuery, replayed).mismatches.join("\n"),
      ).toContain(`${where}: request query: recorded `);
    });

    test(`${name}: what the sanitiser keeps of the fake's answers passes the scan`, async () => {
      const { fixture } = await replayOnFake(session, { issue });
      expect(scanText(JSON.stringify(fixture, null, 2))).toEqual([]);
    });

    for (const lost of ["request", "reply"] as const) {
      test(`${name}: a ${lost} lost at any step still removes what was created`, async () => {
        const before = snapshot(replayState());
        const clean = await replayOnFake(session, { issue });
        // A clean run sends nothing but its recorded steps: no cleanup is left to do.
        // The creation session is one exception, with five unrecorded requests in cleanup: the scripts of its
        // name are listed once more, the second script, which the API accepts, is read and deleted, and the
        // pull zone is read and deleted.
        const total = clean.result.capture.exchanges.length;
        // The pull-zone session reads its zone once more in cleanup, to see that nothing it added is left.
        expect(clean.fake.log.length).toBe(
          total + (session === "creation" ? 5 : session === "pullzone" ? 1 : 0),
        );
        expect(total).toBeGreaterThanOrEqual(
          FLOOR[name] ?? Number.POSITIVE_INFINITY,
        );
        const dirty: number[] = [];
        for (let failing = 0; failing < total; failing++) {
          let count = 0;
          const wrap = (transport: Transport): Transport => {
            return async (request) => {
              if (count++ !== failing) return transport(request);
              // A lost reply: the API did what was asked, and nobody heard.
              if (lost === "reply") await transport(request);
              throw new Error("the connection dropped");
            };
          };
          const { fake, result } = await replayOnFake(session, { issue }, wrap);
          // The message is the session's own: the step, and the error's kind.
          expect(result.error?.message).toMatch(
            /^[a-z0-9/-]+: the request could not be sent or its reply could not be read \(Error\)$/,
          );
          expect(result.capture.complete).toBe(false);
          expect(result.leftBehind).toEqual([]);
          if (JSON.stringify(snapshot(fake.state)) !== JSON.stringify(before)) {
            dirty.push(failing);
          }
        }
        // The request numbers after which something was left on the account.
        expect(dirty).toEqual([]);
      });
    }
  }

  test("a cleanup that fails is reported, not swallowed", async () => {
    // Positive control for `leftBehind`: the delete in cleanup is refused.
    let count = 0;
    const { result, fake } = await replayOnFake(
      "script",
      { issue: false },
      (transport) => (request) => {
        count += 1;
        if (count === 3) return Promise.reject(new Error("dropped"));
        if (request.method === "DELETE") {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        return transport(request);
      },
    );
    expect(result.error?.message).toBe(
      "scripts/list/rejected-key: the request could not be sent or its reply could not be read (Error)",
    );
    expect(result.leftBehind).toEqual([
      'Edge Script "cli-conformance-replay" (the API answered 500)',
    ]);
    expect(fake.state.scripts.size).toBe(1);
  });

  test("a fixture recorded on an account with DNS zones is replayed with DNS zones", async () => {
    const empty = await replayOnFake("pullzone", { issue: false });
    expect(seedFor(empty.fixture)).toEqual({
      matchingDnsZone: false,
      otherDnsZone: false,
    });
    const cases = [
      { matchingDnsZone: true, otherDnsZone: false },
      { matchingDnsZone: false, otherDnsZone: true },
    ];
    for (const seed of cases) {
      const seeded = await replayOnFake(
        "pullzone",
        { issue: false },
        undefined,
        seed,
      );
      expect(seedFor(seeded.fixture)).toEqual(seed);
      // Against a fake with no zone, the same recording does not conform.
      const lines = compareFixture(seeded.fixture, empty.fixture).mismatches;
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.every((line) => line.startsWith("dnszone/"))).toBe(true);
      const again = await replayOnFake(
        "pullzone",
        { issue: false },
        undefined,
        seedFor(seeded.fixture),
      );
      expect(compareFixture(seeded.fixture, again.fixture).mismatches).toEqual(
        [],
      );
    }
  });

  test("between them the sessions get a success from every route of the fake but those no recording ties, which no session sends", async () => {
    const succeeded = new Set<string>();
    for (const [session, issue] of RUNS) {
      const { fixture } = await replayOnFake(session, { issue });
      for (const entry of fixture.exchanges) {
        if (entry.response.status >= 200 && entry.response.status < 300) {
          succeeded.add(routeName(entry.request.method, entry.request.path));
        }
      }
    }
    // Both ways: a route no session reaches is on the fake's list, and a route on that list is reached by none.
    expect([...succeeded].sort()).toEqual(
      ROUTE_NAMES.filter((route) => !FROM_SPEC.includes(route)).sort(),
    );
    expect(FROM_SPEC.length).toBe(8);
  });

  test("the fake is asked with the key the session was given, or with the fake one", async () => {
    const { fake } = await replayOnFake("script", { issue: false });
    const keys = new Set(fake.log.map((entry) => entry.accessKey));
    expect([...keys].sort()).toEqual([
      "fake-conformance-replay-key",
      "fake-rejected-key-not-a-real-key",
    ]);
    const rejected = fake.log.filter((entry) => entry.status === 401);
    expect(rejected.length).toBe(1);
  });

  test("every request with a body says it is JSON, and no other request does", async () => {
    // The fake accepts a write with any Content-Type; the API may not. What
    // the session sends is pinned here, since headers are not recorded.
    const seen: Array<[string, boolean, string | null]> = [];
    await replayOnFake("script", { issue: false }, (transport) => {
      return async (request) => {
        const copy = request.clone();
        const hasBody = (await copy.text()) !== "";
        seen.push([
          request.method,
          hasBody,
          request.headers.get("content-type"),
        ]);
        return transport(request);
      };
    });
    const withBody = seen.filter(([, hasBody]) => hasBody);
    expect(withBody.length).toBeGreaterThan(15);
    expect([...new Set(withBody.map(([, , type]) => type))]).toEqual([
      "application/json",
    ]);
    const without = seen.filter(([, hasBody]) => !hasBody);
    expect(without.length).toBeGreaterThan(15);
    expect([...new Set(without.map(([, , type]) => type))]).toEqual([null]);
    // Every POST and PUT carries one, the empty object of publish included.
    expect(
      seen.filter(
        ([method, hasBody]) =>
          (method === "POST" || method === "PUT") && !hasBody,
      ),
    ).toEqual([]);
  });

  test("a dry run sends nothing and names every step", async () => {
    const fake = createFakeApi();
    for (const session of SESSION_NAMES) {
      const labels = await sessionLabels(session);
      const { fixture } = await replayOnFake(session, { issue: true });
      // Every step the fake run took is in the plan.
      expect(
        fixture.exchanges
          .map((entry) => entry.label)
          .filter((label) => !labels.includes(label)),
      ).toEqual([]);
    }
    expect(fake.log).toEqual([]);
  });
});

describe("the route report", () => {
  const exchange = (
    method: string,
    path: string,
    source: "recording" | "spec",
  ): Fixture["exchanges"][number] => ({
    label: `${method}/${source}`.toLowerCase(),
    source,
    request: { method, path, query: [], body: null },
    response: { status: 204, contentType: null, bodyKind: "empty", body: null },
  });

  test("counts a route as tied only when an exchange was recorded on it", () => {
    const fixture: Fixture = {
      session: "script",
      options: { issue: false },
      exchanges: [
        exchange("GET", "/compute/script/{id}", "recording"),
        exchange("DELETE", "/compute/script/{id}", "spec"),
      ],
    };
    const report = routeReport([fixture]);
    expect(report.tied).toEqual(["GET /compute/script/{id}"]);
    expect(report.fromSpec).toContain("DELETE /compute/script/{id}");
    expect(report.fromSpec).not.toContain("GET /compute/script/{id}");
    expect(report.tied.length + report.fromSpec.length).toBe(
      ROUTE_NAMES.length,
    );
    expect(report.stale).toEqual(
      FROM_SPEC.includes("GET /compute/script/{id}")
        ? ["GET /compute/script/{id}"]
        : [],
    );
    expect(renderRouteReport(report).split("\n")[0]).toBe(
      `conformance: 1 routes tied to a recording, ${ROUTE_NAMES.length - 1} from the spec`,
    );
  });

  test("with no fixture, every route is from the spec", () => {
    const report = routeReport([]);
    expect(report.tied).toEqual([]);
    expect(report.fromSpec).toEqual([...ROUTE_NAMES].sort());
  });
});

describe("the comparison fails on each planted mismatch", () => {
  const recorded = {
    Id: 1,
    Name: "string",
    LastModified: "2001-02-03T04:05:06Z",
    CurrentReleaseId: null,
    Deleted: false,
    Items: [{ Id: 1, Uuid: "string" }],
    Chart: { "2001-02-03T04:05:06Z": 1 },
  };
  const conforming = {
    Id: 9001,
    Name: "alpha",
    LastModified: "2026-03-05T12:00:00Z",
    CurrentReleaseId: null,
    Deleted: true,
    Items: [
      { Id: 3001, Uuid: "release-uuid-3001" },
      { Id: 3002, Uuid: "release-uuid-3002" },
    ],
    Chart: { "2026-03-01T00:00:00Z": 100, "2026-03-02T00:00:00Z": 250 },
  };

  test("a conforming answer has no mismatch", () => {
    expect(compareResponses(response(recorded), response(conforming))).toEqual(
      [],
    );
  });

  const planted: Array<[string, unknown, string[]]> = [
    [
      "a missing key",
      (({ Name: _dropped, ...rest }) => rest)(conforming),
      ["body.Name: recorded, missing from the fake"],
    ],
    [
      "an extra key",
      { ...conforming, Extra: 1 },
      ["body.Extra: sent by the fake, not recorded"],
    ],
    [
      "a changed kind",
      { ...conforming, Id: "9001" },
      ["body.Id: recorded number, the fake sends string"],
    ],
    [
      "a value where null was recorded",
      { ...conforming, CurrentReleaseId: 3003 },
      ["body.CurrentReleaseId: recorded null, the fake sends number"],
    ],
    [
      "a zone-less date where a zoned one was recorded",
      { ...conforming, LastModified: "2026-03-05T12:00:00" },
      [
        "body.LastModified: recorded date (zoned with Z, 0 fractional digits), the fake sends date (zone-less, 0 fractional digits)",
      ],
    ],
    [
      "a date with a fraction where none was recorded",
      { ...conforming, LastModified: "2026-03-05T12:00:00.123Z" },
      [
        "body.LastModified: recorded date (zoned with Z, 0 fractional digits), the fake sends date (zoned with Z, 3 fractional digits)",
      ],
    ],
    [
      "a zero date where a real one was recorded",
      { ...conforming, LastModified: "0001-01-01T00:00:00Z" },
      [
        "body.LastModified: recorded date (zoned with Z, 0 fractional digits), the fake sends date (zero date, zoned with Z, 0 fractional digits)",
      ],
    ],
    [
      "a plain string where a date was recorded",
      { ...conforming, LastModified: "yesterday" },
      [
        "body.LastModified: recorded date (zoned with Z, 0 fractional digits), the fake sends string",
      ],
    ],
    [
      "an array element of another shape",
      { ...conforming, Items: [{ Id: 3001, Uuid: null }] },
      [
        "body.Items[0]: the fake's elements matches no recorded shape (against the first: body.Items[0].Uuid: recorded string, the fake sends null)",
        "body.Items: recorded elements shape #0 is not sent by the fake",
      ],
    ],
    [
      "an empty array where elements were recorded",
      { ...conforming, Items: [] },
      ["body.Items: recorded with elements, the fake sends none"],
    ],
    [
      "a dictionary keyed by zone-less dates",
      { ...conforming, Chart: { "2026-03-01T00:00:00": 100 } },
      [
        "body.Chart{keys}[0]: the fake's keys matches no recorded shape (against the first: body.Chart{keys}[0]: recorded date (zoned with Z, 0 fractional digits), the fake sends date (zone-less, 0 fractional digits))",
        "body.Chart{keys}: recorded keys shape #0 is not sent by the fake",
      ],
    ],
    [
      "an empty dictionary where buckets were recorded",
      { ...conforming, Chart: {} },
      ["body.Chart: recorded map, the fake sends object"],
    ],
  ];

  for (const [name, actual, expected] of planted) {
    test(name, () => {
      expect(compareResponses(response(recorded), response(actual))).toEqual(
        expected,
      );
    });
  }

  test("a changed status", () => {
    expect(
      compareResponses(response(recorded, 200), response(conforming, 201)),
    ).toEqual(["status: recorded 200, the fake sends 201"]);
  });

  test("a changed content type, compared by media type only", () => {
    const html = { ...response(conforming), contentType: "text/html" };
    expect(compareResponses(response(recorded), html)).toEqual([
      "content type: recorded application/json, the fake sends text/html",
    ]);
    const bare = { ...response(conforming), contentType: "Application/JSON" };
    expect(compareResponses(response(recorded), bare)).toEqual([]);
  });

  test("a body where an empty 204 was recorded", () => {
    const empty: RecordedResponse = {
      status: 204,
      contentType: null,
      bodyKind: "empty",
      body: null,
    };
    expect(compareResponses(empty, response(conforming, 204))).toEqual([
      "content type: recorded none, the fake sends application/json",
      "body: recorded empty, the fake sends json",
    ]);
    // An empty body is not a JSON null.
    expect(compareResponses(empty, { ...empty, bodyKind: "json" })).toEqual([
      "body: recorded empty, the fake sends json",
    ]);
  });

  test("an error body with another text, when the recording kept the text", () => {
    const refusal = (key: string, message: string) =>
      response({ ErrorKey: key, Field: "Code", Message: message }, 400);
    expect(
      compareResponses(
        refusal("script.nothing", "Nothing to publish"),
        refusal("script.nothing", "Nothing to publish"),
      ),
    ).toEqual([]);
    expect(
      compareResponses(
        refusal("script.nothing", "Nothing to publish"),
        refusal("script.other", "Nothing to publish"),
      ),
    ).toEqual([
      "body.ErrorKey: the recorded text differs from the fake's (recorded 14 characters, the fake sends 12)",
    ]);
    // A message is compared whole and by case: a longer one and one in other letters both differ.
    for (const other of ["Nothing to publish.", "nothing to publish"]) {
      expect(
        compareResponses(
          refusal("script.nothing", "Nothing to publish"),
          refusal("script.nothing", other),
        ),
      ).toEqual([
        `body.Message: the recorded text differs from the fake's (recorded 18 characters, the fake sends ${other.length})`,
      ]);
    }
    // A text the sanitiser replaced says nothing, so nothing is compared.
    expect(
      compareResponses(
        refusal("script.nothing", "string"),
        refusal("script.nothing", "Anything at all"),
      ),
    ).toEqual([]);
  });

  test("the subset comparison still fails on a kind and on a key only the fake sends", () => {
    const wide = { Id: 1, Name: "string", OriginUrl: "string", Extra: null };
    expect(
      compareValues(wide, { Id: 2, Name: "zone" }, "", { subset: true }),
    ).toEqual([]);
    expect(
      compareValues(wide, { Id: "2", Invented: true }, "", { subset: true }),
    ).toEqual([
      "body.Id: recorded number, the fake sends string",
      "body.Invented: sent by the fake, not recorded",
    ]);
    // Without it, the same pair fails on the keys the fake omits.
    expect(compareValues(wide, { Id: 2, Name: "zone" }, "")).toEqual([
      "body.Extra: recorded, missing from the fake",
      "body.OriginUrl: recorded, missing from the fake",
    ]);
  });
});

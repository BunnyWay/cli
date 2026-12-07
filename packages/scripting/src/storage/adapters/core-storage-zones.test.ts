import { describe, expect, test } from "bun:test";
import {
  StorageZonePublicAddResponseStatus201,
  StorageZonePublicIndexAllResponseStatus200,
  StorageZonePublicIndexResponseStatus200,
} from "@bunny.net/api-client-effect-core";
import {
  describeCause,
  type TraceEvent,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option, Redacted, Schema } from "effect";
import type { Fault, LoggedRequest } from "../../testing/fake-api/handler.ts";
import { IDS, CANARY as SEEDED_CANARY } from "../../testing/fake-api/seed.ts";
import type { Wire } from "../../testing/fake-api/wire.ts";
import {
  MOUNTS,
  type Mount,
  storageZonesOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import { regionCodeFrom, zoneNameFrom } from "../domain/access.ts";
import {
  type StorageZoneId,
  StorageZoneUnread,
  storageZoneIdFrom,
} from "../domain/storage-zone.ts";

/**
 * The adapter of `StorageZones`, over the fake API on its two mounts.
 * What the port promises is in its contract; here is what is the
 * adapter's alone: the requests it sends, what each answer becomes, and
 * that nothing of a zone's answer is in a trace or in a failure.
 */

const zoneNamed = (text: string) => Either.getOrThrow(zoneNameFrom(text));
const zoneId = (id: number): StorageZoneId =>
  Option.getOrThrow(storageZoneIdFrom(id));

const SEEDED = zoneNamed("assets");
const REGION = Option.getOrThrow(regionCodeFrom("DE"));

/** The adapter over a fresh fake API, with every event its transport traces, and the generated client beside it for a control. Built by the helper: this file builds no transport and no layer. */
const over = storageZonesOverFake;

/** What the fake received, whole: the method, the path, the query, the body and the key of each request. */
const received = (fake: { readonly log: ReadonlyArray<LoggedRequest> }) =>
  fake.log.map(({ method, path, query, body, accessKey }) => ({
    method,
    path,
    query,
    body,
    accessKey,
  }));

for (const mount of MOUNTS) {
  describe(`the requests the adapter sends, ${mount}`, () => {
    effectTest(
      "byName is a search by the name, then a read of the zone found by its id; no page, no page size, nothing else in a query",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          expect(Option.isSome(yield* zones.byName(SEEDED))).toBe(true);
          expect(received(fake)).toEqual([
            {
              method: "GET",
              path: "/storagezone",
              query: [["search", "assets"]],
              body: undefined,
              accessKey: TEST_KEY,
            },
            {
              method: "GET",
              path: `/storagezone/${IDS.storageZone}`,
              query: [],
              body: undefined,
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest("a name no zone has is one search, and no read", () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(mount);
        expect(yield* zones.byName(zoneNamed("asset"))).toEqual(Option.none());
        expect(received(fake)).toEqual([
          {
            method: "GET",
            path: "/storagezone",
            query: [["search", "asset"]],
            body: undefined,
            accessKey: TEST_KEY,
          },
        ]);
      }),
    );

    effectTest("byId is one read, with no query", () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(mount);
        yield* zones.byId(zoneId(IDS.storageZone));
        expect(received(fake)).toEqual([
          {
            method: "GET",
            path: `/storagezone/${IDS.storageZone}`,
            query: [],
            body: undefined,
            accessKey: TEST_KEY,
          },
        ]);
      }),
    );

    effectTest(
      "add is one POST of the name and the region in capitals, and nothing else: no replication, no tier",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          yield* zones.add(
            zoneNamed("fresh-zone"),
            Option.getOrThrow(regionCodeFrom("ny")),
          );
          expect(received(fake)).toEqual([
            {
              method: "POST",
              path: "/storagezone",
              query: [],
              body: { Name: "fresh-zone", Region: "NY" },
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest(
      "no request of any operation has includeDeleted or includeCertificate in its query: the queries, whole",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          const added = yield* zones.add(zoneNamed("fresh-zone"), REGION);
          yield* zones.byId(added);
          yield* zones.byName(zoneNamed("fresh-zone"));
          yield* zones.byName(zoneNamed("absent"));
          expect(
            fake.log.map((entry) => [entry.method, entry.path, entry.query]),
          ).toEqual([
            ["POST", "/storagezone", []],
            ["GET", `/storagezone/${added}`, []],
            ["GET", "/storagezone", [["search", "fresh-zone"]]],
            ["GET", `/storagezone/${added}`, []],
            ["GET", "/storagezone", [["search", "absent"]]],
          ]);
        }),
    );
  });

  describe(`what --verbose is told of each request, ${mount}`, () => {
    effectTest(
      "each of the three requests is traced as its two lines and `body-not-shown`, for each side that has a body",
      () =>
        Effect.gen(function* () {
          const { events, zones, baseUrl } = yield* over(mount);
          const added = yield* zones.add(zoneNamed("fresh-zone"), REGION);
          yield* zones.byName(zoneNamed("fresh-zone"));
          const shown = { kind: "body-not-shown", side: "response" };
          // The status text is the mount's: a socket says `Created`, the handler called directly says nothing.
          const answered = (status: number) =>
            expect.objectContaining({ kind: "response", status });
          expect(events).toEqual([
            { kind: "request", method: "POST", url: `${baseUrl}/storagezone` },
            { kind: "body-not-shown", side: "request" },
            answered(201),
            shown,
            {
              kind: "request",
              method: "GET",
              // A query is not shown in a trace, whoever sends it.
              url: `${baseUrl}/storagezone?[redacted]`,
            },
            answered(200),
            shown,
            {
              kind: "request",
              method: "GET",
              url: `${baseUrl}/storagezone/${added}`,
            },
            answered(200),
            shown,
          ]);
        }),
    );

    effectTest(
      "the control: the same three requests with nothing around them are traced with their bodies",
      () =>
        Effect.gen(function* () {
          const { events, bare } = yield* over(mount);
          const api = yield* bare;
          yield* api.addZone({ body: { Name: "fresh-zone", Region: "DE" } });
          yield* api.listZones({ query: { search: "fresh-zone" } });
          yield* api.readZone({ path: { id: IDS.storageZone } });
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "request-body",
            "response",
            "response-body",
            "request",
            "response",
            "response-body",
            "request",
            "response",
            "response-body",
          ]);
        }),
    );
  });
}

describe("what each answer becomes", () => {
  const MOUNT: Mount = "in memory";
  const READ = /^\/storagezone\/\d+$/;

  effectTest(
    "a zone is read as its id, its name, its region in lower case and its password, redacted; nothing else of the answer is kept",
    () =>
      Effect.gen(function* () {
        const { zones } = yield* over(MOUNT);
        const zone = yield* zones.byId(zoneId(IDS.storageZone));
        expect(Object.keys(zone).sort()).toEqual([
          "id",
          "name",
          "password",
          "region",
        ]);
        expect(JSON.parse(JSON.stringify(zone))).toEqual({
          id: IDS.storageZone,
          name: "assets",
          region: "de",
          password: "<redacted>",
        });
        expect(Redacted.value(zone.password)).toBe(SEEDED_CANARY.zonePassword);
        expect(Bun.inspect(zone)).not.toContain(SEEDED_CANARY.zonePassword);
      }),
  );

  for (const [what, fields, missing] of [
    ["a password of null", { Password: null }, "password"],
    ["an empty password", { Password: "" }, "password"],
    ["no password at all", {}, "password"],
    ["a region of null", { Password: "p", Region: null }, "region"],
    ["a region that is no code", { Password: "p", Region: "Mars" }, "region"],
    ["a name of null", { Password: "p", Name: null }, "name"],
    ["a name that is two dots", { Password: "p", Name: ".." }, "name"],
    ["an id of 0", { Password: "p", Id: 0 }, "id"],
    ["Deleted: true", { Password: "p", Deleted: true }, "deleted"],
  ] as const) {
    effectTest(
      `a zone answered with ${what} is StorageZoneUnread, missing ${missing}`,
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(MOUNT);
          fake.faults.push({
            method: "GET",
            path: READ,
            status: 200,
            body: { Id: 7100, Name: "odd-zone", Region: "DE", ...fields },
          });
          const failure = yield* Effect.flip(zones.byId(zoneId(7100)));
          expect(failure._tag).toBe("StorageZoneUnread");
          expect(failure).toMatchObject({ missing });
        }),
    );
  }

  effectTest(
    "a zone found by its name and unusable when read is StorageZoneUnread under the name asked for",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        fake.faults.push({
          method: "GET",
          path: READ,
          status: 200,
          body: { Id: IDS.storageZone, Name: "..", Region: "DE" },
        });
        expect(yield* Effect.flip(zones.byName(SEEDED))).toEqual(
          new StorageZoneUnread({ zone: Option.some(SEEDED), missing: "name" }),
        );
      }),
  );

  effectTest(
    "a listed zone of the name that has no id is StorageZoneUnread, and nothing is read",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        fake.faults.push({
          method: "GET",
          path: "/storagezone",
          status: 200,
          body: [{ Name: "assets" }],
        });
        expect(yield* Effect.flip(zones.byName(SEEDED))).toEqual(
          new StorageZoneUnread({ zone: Option.some(SEEDED), missing: "id" }),
        );
        expect(fake.log.map((entry) => entry.path)).toEqual(["/storagezone"]);
      }),
  );

  effectTest(
    "of two listed zones of the name, the one marked deleted is passed over and the other is read",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        fake.faults.push({
          method: "GET",
          path: "/storagezone",
          status: 200,
          body: [
            { Id: 7200, Name: "assets", Deleted: true },
            { Id: 7201, Name: "assets-more" },
            { Id: IDS.storageZone, Name: "assets" },
          ],
        });
        const found = Option.getOrThrow(yield* zones.byName(SEEDED));
        expect(found.id).toBe(zoneId(IDS.storageZone));
        expect(fake.log.map((entry) => entry.path)).toEqual([
          "/storagezone",
          `/storagezone/${IDS.storageZone}`,
        ]);
      }),
  );

  effectTest(
    "an id the account has no zone under is the API's 404, and a key it refuses its 401",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        expect(yield* Effect.flip(zones.byId(zoneId(7999)))).toMatchObject({
          _tag: "ApiRejected",
          status: 404,
          operation: "storageZonePublicIndex",
        });
        fake.validKeys.clear();
        for (const refused of [
          Effect.asVoid(zones.byId(zoneId(IDS.storageZone))),
          Effect.asVoid(zones.byName(SEEDED)),
          Effect.asVoid(zones.add(zoneNamed("fresh-zone"), REGION)),
        ]) {
          expect(yield* Effect.flip(refused)).toMatchObject({
            _tag: "ApiRejected",
            status: 401,
          });
        }
      }),
  );

  describe("an add", () => {
    const ADD = { method: "POST", path: "/storagezone" } as const;
    const FRESH = zoneNamed("fresh-zone");
    const unread = new StorageZoneUnread({
      zone: Option.some(FRESH),
      missing: "id",
    });

    effectTest("answers the id of the 201's body, and the zone is there", () =>
      Effect.gen(function* () {
        const { fake, storage, zones } = yield* over(MOUNT);
        const id = yield* zones.add(FRESH, REGION);
        expect(fake.state.storageZones.map((zone) => zone.Id)).toEqual([
          IDS.storageZone,
          id,
        ]);
        expect(storage.state.zones.get("fresh-zone")?.id).toBe(id);
      }),
    );

    for (const status of [200, 202]) {
      effectTest(
        `answered ${status}, a success status the spec does not declare, with a zone: the id is read all the same`,
        () =>
          Effect.gen(function* () {
            const { fake, zones } = yield* over(MOUNT);
            fake.faults.push({ ...ADD, status, body: { Id: 7300, Name: "x" } });
            expect(yield* zones.add(FRESH, REGION)).toBe(zoneId(7300));
          }),
      );
    }

    for (const [what, fault] of [
      ["201 with a body that has no id", { status: 201, body: { Name: "x" } }],
      ["201 with an id of 0", { status: 201, body: { Id: 0 } }],
      ["201 with an id that is text", { status: 201, body: { Id: "7300" } }],
      ["201 with a list", { status: 201, body: [{ Id: 7300 }] }],
      ["201 with no body", { status: 201 }],
      ["204 with no body", { status: 204 }],
      ["202 with a body that has no id", { status: 202, body: { Name: "x" } }],
      [
        "201 with JSON cut short",
        { status: 201, body: '{"Id":73', contentType: "application/json" },
      ],
      [
        "201 with a page of text",
        { status: 201, body: "<html>a page</html>", contentType: "text/html" },
      ],
    ] as const) {
      effectTest(
        `answered ${what} is StorageZoneUnread, missing the id: the write is not reported as one that did not happen`,
        () =>
          Effect.gen(function* () {
            const { fake, zones } = yield* over(MOUNT);
            fake.faults.push({ ...ADD, ...fault });
            expect(yield* Effect.flip(zones.add(FRESH, REGION))).toEqual(
              unread,
            );
          }),
      );
    }

    effectTest(
      "refused is the API's refusal with its sentence and its field, and a 500 is a 500: neither says a zone was added",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(MOUNT);
          expect(yield* Effect.flip(zones.add(SEEDED, REGION))).toMatchObject({
            _tag: "ApiRejected",
            status: 400,
            operation: "storageZonePublicAdd",
            message: "The storage zone name is already taken.",
            field: "Name",
          });
          fake.faults.push({ ...ADD, status: 500 });
          expect(yield* Effect.flip(zones.add(FRESH, REGION))).toMatchObject({
            _tag: "ApiRejected",
            status: 500,
          });
        }),
    );
  });
});

// ---------------------------------------------------------------------------
// The canaries
// ---------------------------------------------------------------------------

/**
 * **Nothing of a whole-zone answer is in a trace or in a failure.** The
 * three answers of this adapter (the list, the read, the 201 of an add)
 * are each a whole storage zone: its two passwords, and every pull zone
 * that serves from it, with its keys, its origin and its rules.
 *
 * The marked fields are the literal lists below, each name checked
 * against the generated model by its type. Among them, on a nested pull
 * zone, its own `UserId`, `ErrorPageStatuspageCode` (custom code, as its
 * neighbour `ErrorPageCustomCode`), `LogForwardingHostname`,
 * `OptimizerWatermarkUrl` and `PreloadingScreenLogoUrl` (addresses a user
 * types, which can hold a token); and on each of its hostnames
 * `Certificate` and `CertificateKey`.
 *
 * Each failure is searched where a failure can be read in this package:
 * as the kit describes it without strictness (`describeCause`, which is
 * what `--verbose` prints), as `Bun.inspect` shows it, as JSON, and in
 * every event of a traced transport. **The search "as the command prints
 * it"** (the error line and the JSON document of `deploy`, run under
 * `--verbose`) is the command's to make, in its own test: no command
 * sends these requests yet.
 */
type WireZone = Wire<typeof StorageZonePublicIndexResponseStatus200>;
type WirePullZone = NonNullable<WireZone["PullZones"]>[number];
type WireHostname = NonNullable<WirePullZone["Hostnames"]>[number];
type WireRule = NonNullable<WirePullZone["EdgeRules"]>[number];
type WireTrigger = NonNullable<WireRule["Triggers"]>[number];
type WireExtraAction = NonNullable<WireRule["ExtraActions"]>[number];

const ZONE_MARKED = [
  "Password",
  "ReadOnlyPassword",
  "UserId",
] as const satisfies ReadonlyArray<keyof WireZone>;

const PULL_ZONE_MARKED = [
  "ZoneSecurityKey",
  "AWSSigningKey",
  "AWSSigningSecret",
  "LogForwardingToken",
  "OriginUrl",
  "OriginHostHeader",
  "OriginLinkValue",
  "ErrorPageCustomCode",
  "PreloadingScreenCode",
  "OptimizerStaticHtmlWordPressBypassCookie",
  // Added on reading the generated model.
  "UserId",
  "ErrorPageStatuspageCode",
  "LogForwardingHostname",
  "OptimizerWatermarkUrl",
  "PreloadingScreenLogoUrl",
] as const satisfies ReadonlyArray<keyof WirePullZone>;

// Added on reading the generated model: a nested pull zone lists its hostnames whole.
const HOSTNAME_MARKED = [
  "Certificate",
  "CertificateKey",
] as const satisfies ReadonlyArray<keyof WireHostname>;

const RULE_MARKED = [
  "Description",
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireRule>;

const TRIGGER_MARKED = ["Parameter1"] as const satisfies ReadonlyArray<
  keyof WireTrigger
>;

/** A trigger's patterns are a list: one canary in it. */
const TRIGGER_PATTERNS = "PatternMatches" satisfies keyof WireTrigger;

const EXTRA_ACTION_MARKED = [
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireExtraAction>;

/** How many canaries a marked zone holds: one per marked field, and one pattern. */
const MARKS =
  ZONE_MARKED.length +
  PULL_ZONE_MARKED.length +
  HOSTNAME_MARKED.length +
  RULE_MARKED.length +
  TRIGGER_MARKED.length +
  1 +
  EXTRA_ACTION_MARKED.length;

/** The word every canary starts with, and nothing else here holds. */
const CANARY = "CANARY";

/** How many times the word is in a text. */
const canaries = (text: string): number => text.split(CANARY).length - 1;

/** A canary for each name: the word, where it is and the field. */
const marks = <K extends string>(
  where: string,
  names: ReadonlyArray<K>,
): Record<K, string> => {
  const made: Partial<Record<K, string>> = {};
  for (const name of names) made[name] = `${CANARY}-${where}-${name}`;
  // Every name of the list was given a value just above: the cast says so, which the loop cannot.
  return made as Record<K, string>;
};

/** A storage zone as the API can answer it, with a canary in every marked field. Invented ids and names. */
const markedZone = (): WireZone => ({
  Id: 7100,
  Name: "marked-zone",
  Region: "DE",
  Deleted: false,
  StorageUsed: 1234,
  FilesStored: 5,
  ...marks("zone", ZONE_MARKED),
  PullZones: [
    {
      Id: 2100,
      Name: "marked-pull-zone",
      StorageZoneId: 7100,
      OriginType: 2,
      ...marks("pull-zone", PULL_ZONE_MARKED),
      Hostnames: [
        {
          Id: 6100,
          Value: "marked-pull-zone.b-cdn.test",
          IsSystemHostname: true,
          ...marks("hostname", HOSTNAME_MARKED),
        },
      ],
      EdgeRules: [
        {
          Guid: "00000000-0000-4000-8000-000000000001",
          ActionType: 15,
          Enabled: true,
          ...marks("rule", RULE_MARKED),
          Triggers: [
            {
              Type: 8,
              PatternMatchingType: 0,
              [TRIGGER_PATTERNS]: [`${CANARY}-trigger-${TRIGGER_PATTERNS}`],
              ...marks("trigger", TRIGGER_MARKED),
            },
          ],
          ExtraActions: [
            { ActionType: 16, ...marks("extra-action", EXTRA_ACTION_MARKED) },
          ],
        },
      ],
    },
  ],
});

type Answer = "list" | "read" | "add";

const ROUTE = {
  list: { method: "GET", path: "/storagezone" },
  read: { method: "GET", path: /^\/storagezone\/\d+$/ },
  add: { method: "POST", path: "/storagezone" },
} as const satisfies Record<Answer, Pick<Fault, "method" | "path">>;

/** The success status the spec declares for each answer. */
const DECLARED = { list: 200, read: 200, add: 201 } as const;

/** An answer's body around a zone: the list is an array of zones, the other two are the zone. */
const bodyOf = (answer: Answer, zone: unknown): unknown =>
  answer === "list" ? [zone] : zone;

const MARKED_NAME = zoneNamed("marked-zone");

/** The five ways a marked answer can fail the client, as a fault of the fake for each of the three answers. */
const FAILURES: ReadonlyArray<{
  readonly what: string;
  readonly fault: (
    answer: Answer,
  ) => Pick<Fault, "status" | "body" | "contentType">;
}> = [
  {
    what: "a neighbouring field of the wrong type",
    fault: (answer) => ({
      status: DECLARED[answer],
      body: bodyOf(answer, { ...markedZone(), StorageUsed: "a great deal" }),
    }),
  },
  {
    what: "the wrong shape whole: an envelope where an array is typed, an array where a zone is",
    fault: (answer) => ({
      status: DECLARED[answer],
      body:
        answer === "list"
          ? {
              Items: [markedZone()],
              CurrentPage: 1,
              TotalItems: 1,
              HasMoreItems: false,
            }
          : [markedZone()],
    }),
  },
  {
    what: "the marked field itself of the wrong kind",
    fault: (answer) => ({
      status: DECLARED[answer],
      body: bodyOf(answer, {
        ...markedZone(),
        Password: [`${CANARY}-zone-Password-in-a-list`],
      }),
    }),
  },
  {
    what: "the marked answer under a success status the spec does not declare",
    fault: (answer) => ({
      status: 202,
      // An add reads the id of such an answer and succeeds: its failure is the same answer with no id.
      body: bodyOf(
        answer,
        answer === "add" ? { ...markedZone(), Id: undefined } : markedZone(),
      ),
    }),
  },
  {
    what: "the marked answer cut short and sent as text/plain",
    fault: (answer) => ({
      status: DECLARED[answer],
      body: JSON.stringify(bodyOf(answer, markedZone())).slice(0, 900),
      contentType: "text/plain",
    }),
  },
];

/** Everywhere a failure and its exchange can be read from, as text. */
const readings = (failure: unknown, events: ReadonlyArray<TraceEvent>) => ({
  described: describeCause(failure),
  inspected: Bun.inspect(failure),
  inspectedDeep: Bun.inspect(failure, { depth: 50 }),
  json: JSON.stringify(failure),
  trace: JSON.stringify(events),
});

const count = (texts: Record<string, string>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(texts).map(([where, text]) => [where, canaries(text)]),
  );

const NOWHERE = {
  described: 0,
  inspected: 0,
  inspectedDeep: 0,
  json: 0,
  trace: 0,
};

describe("the marked answer", () => {
  test("is one the generated client reads, under each of the three operations, and holds a canary at every marked field", () => {
    const strict = { onExcessProperty: "error" } as const;
    expect(
      Schema.decodeUnknownEither(StorageZonePublicIndexResponseStatus200)(
        markedZone(),
        strict,
      )._tag,
    ).toBe("Right");
    expect(
      Schema.decodeUnknownEither(StorageZonePublicAddResponseStatus201)(
        markedZone(),
        strict,
      )._tag,
    ).toBe("Right");
    expect(
      Schema.decodeUnknownEither(StorageZonePublicIndexAllResponseStatus200)(
        [markedZone()],
        strict,
      )._tag,
    ).toBe("Right");
    expect(MARKS).toBe(29);
    expect(canaries(JSON.stringify(markedZone()))).toBe(MARKS);
    // No two canaries are one: each field has its own.
    expect(
      new Set(JSON.stringify(markedZone()).match(/CANARY-[A-Za-z0-9-]+/g)).size,
    ).toBe(MARKS);
  });
});

for (const mount of MOUNTS) {
  describe(`a marked answer that is read, ${mount}`, () => {
    effectTest(
      "the zone read holds no canary, as Bun.inspect shows it or as JSON; nor does the trace of the three requests",
      () =>
        Effect.gen(function* () {
          const { fake, events, zones } = yield* over(mount);
          for (const answer of ["list", "read", "add"] as const) {
            fake.faults.push({
              ...ROUTE[answer],
              status: DECLARED[answer],
              body: bodyOf(answer, markedZone()),
            });
          }
          const read = yield* zones.byId(zoneId(7100));
          const found = Option.getOrThrow(yield* zones.byName(MARKED_NAME));
          const added = yield* zones.add(MARKED_NAME, REGION);
          expect(added).toBe(zoneId(7100));
          for (const value of [read, found, added]) {
            expect(canaries(Bun.inspect(value, { depth: 50 }))).toBe(0);
            expect(canaries(JSON.stringify(value))).toBe(0);
          }
          // The password is the marked one, and it is not shown.
          expect(Redacted.value(read.password)).toBe(`${CANARY}-zone-Password`);
          expect(fake.log).toHaveLength(4);
          expect(canaries(JSON.stringify(events))).toBe(0);
        }),
    );

    effectTest(
      "the control: read by the generated client with nothing around it, the trace of each of the three holds canaries",
      () =>
        Effect.gen(function* () {
          const { fake, events, bare } = yield* over(mount);
          const api = yield* bare;
          for (const answer of ["list", "read", "add"] as const) {
            fake.faults.push({
              ...ROUTE[answer],
              status: DECLARED[answer],
              body: bodyOf(answer, markedZone()),
            });
            const before = canaries(JSON.stringify(events));
            if (answer === "list") yield* api.listZones({});
            if (answer === "read") yield* api.readZone({ path: { id: 7100 } });
            if (answer === "add") {
              yield* api.addZone({ body: { Name: "x", Region: "DE" } });
            }
            expect(canaries(JSON.stringify(events))).toBeGreaterThan(before);
          }
        }),
    );
  });

  for (const answer of ["list", "read", "add"] as const) {
    describe(`a marked answer of the ${answer} that fails, ${mount}`, () => {
      for (const { what, fault } of FAILURES) {
        effectTest(
          `${what}: the failure holds no canary, described, inspected or as JSON, and the trace holds none`,
          () =>
            Effect.gen(function* () {
              const { fake, events, zones } = yield* over(mount);
              fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const failure = yield* Effect.flip(
                answer === "list"
                  ? Effect.asVoid(zones.byName(MARKED_NAME))
                  : answer === "read"
                    ? Effect.asVoid(zones.byId(zoneId(7100)))
                    : Effect.asVoid(zones.add(MARKED_NAME, REGION)),
              );
              expect(fake.log).toHaveLength(1);
              expect(count(readings(failure, events))).toEqual(NOWHERE);
              expect(events).toContainEqual({
                kind: "body-not-shown",
                side: "response",
              });
            }),
        );

        effectTest(
          `${what}: the control, the same answer through the generated client with nothing around it, holds canaries`,
          () =>
            Effect.gen(function* () {
              const { fake, events, bare } = yield* over(mount);
              const api = yield* bare;
              fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const failure = yield* Effect.flip(
                answer === "list"
                  ? Effect.asVoid(
                      withApiFailures(
                        api.listZones({ query: { search: "marked-zone" } }),
                      ),
                    )
                  : answer === "read"
                    ? Effect.asVoid(
                        withApiFailures(api.readZone({ path: { id: 7100 } })),
                      )
                    : // An add under an undeclared success status is a failure of the client's own, with the body in it.
                      Effect.asVoid(
                        withApiFailures(
                          api.addZone({
                            body: { Name: "marked-zone", Region: "DE" },
                          }),
                        ),
                      ),
              );
              const found = count(readings(failure, events));
              expect(
                Object.values(found).reduce((sum, one) => sum + one, 0),
              ).toBeGreaterThan(0);
              // The trace is where the body always is when nothing covers it.
              expect(found.trace).toBeGreaterThan(0);
            }),
        );
      }
    });
  }
}

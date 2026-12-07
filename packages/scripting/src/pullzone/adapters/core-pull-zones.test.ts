import { describe, expect, test } from "bun:test";
import {
  PullZonePublicIndexAllResponseStatus200,
  PullZonePublicIndexResponseStatus200,
  PullZonePublicUpdatePullZoneResponseStatus200,
} from "@bunny.net/api-client-effect-core";
import {
  describeCause,
  type TraceEvent,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option, Schema } from "effect";
import type { Fault, LoggedRequest } from "../../testing/fake-api/handler.ts";
import { IDS } from "../../testing/fake-api/seed.ts";
import type { Wire } from "../../testing/fake-api/wire.ts";
import {
  MOUNTS,
  type Mount,
  pullZonesOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import { PullZoneId, PullZoneNotFound } from "../domain/hostname.ts";
import {
  PullZoneUnread,
  pullZoneNameFrom,
  storageOriginIdFrom,
} from "../domain/pull-zone.ts";
import {
  type RuleStep,
  RuleUnreadable,
  ruleGuidFrom,
  ruleScriptFrom,
} from "../domain/script-rule.ts";
import { pullZonePlan } from "../usecases/plan-pull-zone.ts";

/**
 * The adapter of `PullZones`, over the fake API on its two mounts. What
 * the port promises is in its contract; here is what is the adapter's
 * alone: the requests it sends, what each answer becomes, and that
 * nothing of a zone's answer is in a trace or in a failure.
 */

const zoneNamed = (text: string) => Option.getOrThrow(pullZoneNameFrom(text));

const ZONE = PullZoneId.make(IDS.alphaZone);
const SEEDED = zoneNamed("alpha-zone");
const FRESH = zoneNamed("fresh-pull-zone");
const STORAGE = Option.getOrThrow(storageOriginIdFrom(IDS.storageZone));
const SCRIPT = Option.getOrThrow(ruleScriptFrom(IDS.alpha, "alpha-standalone"));
const GUID = Option.getOrThrow(
  ruleGuidFrom("00000000-0000-4000-8000-000000000001"),
);

const ADD_404: RuleStep = { action: "add", kind: "404", script: SCRIPT };
const UPDATE_POST: RuleStep = {
  action: "update",
  kind: "POST",
  script: SCRIPT,
  guid: GUID,
  replaces: Option.none(),
};

/** The 404 rule for the script, as it is sent: every key, whole. */
const SENT_404 = {
  ActionType: 21,
  ActionParameter1: String(IDS.alpha),
  ActionParameter2: "alpha-standalone",
  Triggers: [{ Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 }],
  ExtraActions: [{ ActionType: 24 }],
  TriggerMatchingType: 0,
  Description: "",
  Enabled: true,
};

const RULES = /^\/pullzone\/\d+\/edgerules\/addOrUpdate$/;

/** The adapter over a fresh fake API, with every event its transport traces, and the context's core client beside it for a control. Built by the helper: this file builds no transport and no layer. */
const over = pullZonesOverFake;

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
    effectTest("byId is one read, with no query and no body", () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(mount);
        yield* zones.byId(ZONE, SCRIPT);
        expect(received(fake)).toEqual([
          {
            method: "GET",
            path: `/pullzone/${IDS.alphaZone}`,
            query: [],
            body: undefined,
            accessKey: TEST_KEY,
          },
        ]);
      }),
    );

    effectTest(
      "byName is one search by the name: no page, no page size, nothing else in the query, and no read after it",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          expect(yield* zones.byName(SEEDED, SCRIPT)).toHaveLength(1);
          expect(yield* zones.byName(zoneNamed("alpha"), SCRIPT)).toEqual([]);
          expect(received(fake)).toEqual([
            {
              method: "GET",
              path: "/pullzone",
              query: [["search", "alpha-zone"]],
              body: undefined,
              accessKey: TEST_KEY,
            },
            {
              method: "GET",
              path: "/pullzone",
              query: [["search", "alpha"]],
              body: undefined,
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest(
      "add is one POST of the name, the storage origin type and the storage zone's id, and nothing else: no script, no address",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          yield* zones.add({ name: FRESH, storageZoneId: STORAGE });
          expect(received(fake)).toEqual([
            {
              method: "POST",
              path: "/pullzone",
              query: [],
              body: {
                Name: "fresh-pull-zone",
                OriginType: 2,
                StorageZoneId: IDS.storageZone,
              },
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest(
      "serveFrom is one POST to the zone of the storage origin type and the storage zone's id, and nothing else: neither EdgeScriptId nor MiddlewareScriptId",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          yield* zones.serveFrom(ZONE, STORAGE);
          expect(received(fake)).toEqual([
            {
              method: "POST",
              path: `/pullzone/${IDS.alphaZone}`,
              query: [],
              body: { OriginType: 2, StorageZoneId: IDS.storageZone },
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest(
      "putRule is one POST of the rule, whole: an add without a Guid, an update with it, neither with an order",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          yield* zones.putRule(ZONE, ADD_404);
          // The update is of a rule the zone does not have: refused, and sent all the same.
          yield* Effect.flip(zones.putRule(ZONE, UPDATE_POST));
          const path = `/pullzone/${IDS.alphaZone}/edgerules/addOrUpdate`;
          expect(received(fake)).toEqual([
            {
              method: "POST",
              path,
              query: [],
              body: SENT_404,
              accessKey: TEST_KEY,
            },
            {
              method: "POST",
              path,
              query: [],
              body: {
                ...SENT_404,
                Triggers: [
                  { Type: 9, PatternMatches: ["POST"], PatternMatchingType: 0 },
                ],
                Guid: GUID,
              },
              accessKey: TEST_KEY,
            },
          ]);
        }),
    );

    effectTest(
      "no request of any operation has includeCertificate, a page or a page size in its query: the queries, whole",
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(mount);
          yield* zones.add({ name: FRESH, storageZoneId: STORAGE });
          const [added] = yield* zones.byName(FRESH, SCRIPT);
          if (added === undefined) throw new Error("the zone was not found");
          yield* zones.byId(added.id, SCRIPT);
          yield* zones.serveFrom(added.id, STORAGE);
          yield* zones.putRule(added.id, ADD_404);
          expect(
            fake.log.map((entry) => [entry.method, entry.path, entry.query]),
          ).toEqual([
            ["POST", "/pullzone", []],
            ["GET", "/pullzone", [["search", "fresh-pull-zone"]]],
            ["GET", `/pullzone/${added.id}`, []],
            ["POST", `/pullzone/${added.id}`, []],
            ["POST", `/pullzone/${added.id}/edgerules/addOrUpdate`, []],
          ]);
        }),
    );
  });

  describe(`what --verbose is told of each request, ${mount}`, () => {
    // The status text is the mount's: a socket says `Created`, the handler called directly says nothing.
    const answered = (status: number) =>
      expect.objectContaining({ kind: "response", status });
    const shown = { kind: "body-not-shown", side: "response" } as const;
    const sent = { kind: "body-not-shown", side: "request" } as const;

    effectTest(
      "each of the five requests is traced as its two lines and `body-not-shown`, for each side that has a body",
      () =>
        Effect.gen(function* () {
          const { events, zones, baseUrl } = yield* over(mount);
          yield* zones.byId(ZONE, SCRIPT);
          yield* zones.byName(SEEDED, SCRIPT);
          yield* zones.add({ name: FRESH, storageZoneId: STORAGE });
          yield* zones.serveFrom(ZONE, STORAGE);
          yield* zones.putRule(ZONE, ADD_404);
          const zone = `${baseUrl}/pullzone/${IDS.alphaZone}`;
          expect(events).toEqual([
            { kind: "request", method: "GET", url: zone },
            answered(200),
            shown,
            {
              kind: "request",
              method: "GET",
              // A query is not shown in a trace, whoever sends it.
              url: `${baseUrl}/pullzone?[redacted]`,
            },
            answered(200),
            shown,
            // The two 201s the spec types empty are sent with no body by the fake: nothing to show.
            { kind: "request", method: "POST", url: `${baseUrl}/pullzone` },
            sent,
            answered(201),
            { kind: "request", method: "POST", url: zone },
            sent,
            answered(200),
            shown,
            {
              kind: "request",
              method: "POST",
              url: `${zone}/edgerules/addOrUpdate`,
            },
            sent,
            answered(201),
          ]);
        }),
    );

    effectTest(
      "the two 201s the spec types empty, sent with a body: `body-not-shown`, and the write is done",
      () =>
        Effect.gen(function* () {
          const { fake, events, zones } = yield* over(mount);
          fake.faults.push(
            {
              method: "POST",
              path: "/pullzone",
              status: 201,
              body: { Id: 9100, ZoneSecurityKey: "CANARY-in-a-201" },
            },
            {
              method: "POST",
              path: RULES,
              status: 201,
              body: { ...SENT_404, Description: "CANARY-in-a-201" },
            },
          );
          yield* zones.add({ name: FRESH, storageZoneId: STORAGE });
          yield* zones.putRule(ZONE, ADD_404);
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "body-not-shown",
            "response",
            "body-not-shown",
            "request",
            "body-not-shown",
            "response",
            "body-not-shown",
          ]);
          expect(
            events.filter((event) => event.kind === "body-not-shown"),
          ).toEqual([sent, shown, sent, shown]);
          expect(JSON.stringify(events)).not.toContain("CANARY");
        }),
    );

    effectTest(
      "the control: the same two 201s through the client with nothing around it are traced with the body that came",
      () =>
        Effect.gen(function* () {
          const { fake, events, bare } = yield* over(mount);
          const api = yield* bare;
          fake.faults.push(
            {
              method: "POST",
              path: "/pullzone",
              status: 201,
              body: { Id: 9100, ZoneSecurityKey: "CANARY-in-a-201" },
            },
            {
              method: "POST",
              path: RULES,
              status: 201,
              body: { ...SENT_404, Description: "CANARY-in-a-201" },
            },
          );
          yield* api.addZone({ body: { Name: "fresh-pull-zone" } });
          yield* api.putEdgeRule({
            path: { pullZoneId: IDS.alphaZone },
            body: { ActionType: 21 },
          });
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "request-body",
            "response",
            "response-body",
            "request",
            "request-body",
            "response",
            "response-body",
          ]);
          // A key the trace knows by name is withheld; a rule's description is not such a name.
          expect(JSON.stringify(events)).toContain("CANARY-in-a-201");
        }),
    );

    effectTest(
      "the control: the five requests with nothing around them are traced with their bodies",
      () =>
        Effect.gen(function* () {
          const { events, bare } = yield* over(mount);
          const api = yield* bare;
          yield* api.readZoneWhole({ path: { id: IDS.alphaZone } });
          yield* api.listZones({ query: { search: "alpha-zone" } });
          yield* api.addZone({ body: { Name: "fresh-pull-zone" } });
          yield* api.updateZone({
            path: { id: IDS.alphaZone },
            body: { OriginType: 2 },
          });
          yield* api.putEdgeRule({
            path: { pullZoneId: IDS.alphaZone },
            body: { ActionType: 21 },
          });
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "response",
            "response-body",
            "request",
            "response",
            "response-body",
            "request",
            "request-body",
            "response",
            // The empty body of a 201, which a trace with nothing around it reads to say so.
            "response-text",
            "request",
            "request-body",
            "response",
            "response-body",
            "request",
            "request-body",
            "response",
            "response-text",
          ]);
        }),
    );
  });
}

describe("what each answer becomes", () => {
  const MOUNT: Mount = "in memory";
  const READ = /^\/pullzone\/\d+$/;
  const HOSTNAME = {
    Id: 6100,
    Value: "odd-zone.b-cdn.test",
    IsSystemHostname: true,
  };

  const ODD_ZONE = { Id: 2100, Name: "odd-zone", Hostnames: [HOSTNAME] };

  effectTest(
    "a zone is read as its id, its name, its origin, its system hostname, its rules and the script it was read for; nothing else of the answer is kept",
    () =>
      Effect.gen(function* () {
        const { zones } = yield* over(MOUNT);
        const zone = yield* zones.byId(ZONE, SCRIPT);
        expect(Object.keys(zone).sort()).toEqual([
          "hostname",
          "id",
          "name",
          "origin",
          "otherRules",
          "readFor",
          "rules",
        ]);
        expect(JSON.parse(JSON.stringify(zone))).toEqual({
          id: IDS.alphaZone,
          name: "alpha-zone",
          origin: { kind: "other" },
          // The system hostname, which the zone lists last, and neither of its two custom ones.
          hostname: {
            id: 6001,
            name: "alpha-zone.b-cdn.test",
            system: true,
            managed: false,
            certified: true,
            certificateStated: true,
            forceSsl: false,
            provision: "managed",
            key: "ecdsa",
          },
          rules: [],
          otherRules: 0,
          readFor: { id: IDS.alpha, name: "alpha-standalone" },
        });
      }),
  );

  for (const [what, fields, missing] of [
    ["no id", { Id: undefined }, "id"],
    ["an id of 0", { Id: 0 }, "id"],
    ["a name of null", { Name: null }, "name"],
    ["an empty name", { Name: "" }, "name"],
    ["no name", { Name: undefined }, "name"],
    ["no hostnames", { Hostnames: undefined }, "hostname"],
    ["hostnames of null", { Hostnames: null }, "hostname"],
    [
      "custom hostnames only",
      { Hostnames: [{ ...HOSTNAME, IsSystemHostname: false }] },
      "hostname",
    ],
    [
      "a system hostname with no id",
      { Hostnames: [{ ...HOSTNAME, Id: undefined }] },
      "hostname",
    ],
    [
      "a system hostname with a name of null",
      { Hostnames: [{ ...HOSTNAME, Value: null }] },
      "hostname",
    ],
    [
      "a system hostname with an empty name",
      { Hostnames: [{ ...HOSTNAME, Value: "" }] },
      "hostname",
    ],
  ] as const) {
    effectTest(
      `a zone answered with ${what} is PullZoneUnread, missing its ${missing}`,
      () =>
        Effect.gen(function* () {
          const { fake, zones } = yield* over(MOUNT);
          fake.faults.push({
            method: "GET",
            path: READ,
            status: 200,
            // A field given as `undefined` is one the answer does not hold: JSON leaves it out.
            body: { ...ODD_ZONE, ...fields },
          });
          expect(
            yield* Effect.flip(zones.byId(PullZoneId.make(2100), SCRIPT)),
          ).toEqual(new PullZoneUnread({ missing }));
        }),
    );
  }

  effectTest(
    "the origin is the storage zone only when the answer states the storage type and a positive id; a type sent as null is a type left out",
    () =>
      Effect.gen(function* () {
        for (const [fields, origin] of [
          [
            { OriginType: 2, StorageZoneId: 7001 },
            { kind: "storage", id: 7001 },
          ],
          [{ OriginType: 2, StorageZoneId: 0 }, { kind: "other" }],
          [{ OriginType: 2 }, { kind: "other" }],
          [{ OriginType: 4, StorageZoneId: 7001 }, { kind: "other" }],
          [{ OriginType: 0, StorageZoneId: 7001 }, { kind: "other" }],
          [{ StorageZoneId: 7001 }, { kind: "other" }],
        ] as const) {
          const { fake, zones } = yield* over(MOUNT);
          fake.faults.push({
            method: "GET",
            path: READ,
            status: 200,
            body: { Id: 2100, Name: "z", Hostnames: [HOSTNAME], ...fields },
          });
          const zone = yield* zones.byId(PullZoneId.make(2100), SCRIPT);
          expect(JSON.parse(JSON.stringify(zone.origin))).toEqual(origin);
        }
      }),
  );

  effectTest(
    "a zone's rules are read for the script: ours in kind kept as their reading, the others counted, and one of ours that cannot be read fails the zone",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        const body = (rules: unknown[]) => ({
          Id: 2100,
          Name: "z",
          Hostnames: [HOSTNAME],
          EdgeRules: rules,
        });
        fake.faults.push({
          method: "GET",
          path: READ,
          status: 200,
          times: 1,
          body: body([
            { Guid: "x", ActionType: 15, Description: "another's" },
            { ...SENT_404, Guid: GUID, ActionParameter2: "an-older-name" },
            { ActionType: 0 },
          ]),
        });
        const zone = yield* zones.byId(PullZoneId.make(2100), SCRIPT);
        expect(zone.rules).toEqual([
          {
            guid: GUID,
            kind: "404",
            script: SCRIPT.id,
            enabled: true,
            readOnly: false,
            exact: false,
          },
        ]);
        expect(zone.otherRules).toBe(2);
        fake.faults.push({
          method: "GET",
          path: READ,
          status: 200,
          body: body([{ ...SENT_404, Guid: "not-a-uuid" }]),
        });
        expect(
          yield* Effect.flip(zones.byId(PullZoneId.make(2100), SCRIPT)),
        ).toEqual(new RuleUnreadable({ kind: "404" }));
      }),
  );

  effectTest(
    "an id the account has no zone under is PullZoneNotFound with the field the API names, never a zone; and a key it refuses is its 401 on each of the five",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        const missing = PullZoneId.make(2999);
        expect(yield* Effect.flip(zones.byId(missing, SCRIPT))).toEqual(
          new PullZoneNotFound({ zone: missing, field: "PullZone" }),
        );
        fake.validKeys.clear();
        for (const refused of [
          Effect.asVoid(zones.byId(ZONE, SCRIPT)),
          Effect.asVoid(zones.byName(SEEDED, SCRIPT)),
          zones.add({ name: FRESH, storageZoneId: STORAGE }),
          zones.serveFrom(ZONE, STORAGE),
          zones.putRule(ZONE, ADD_404),
        ]) {
          expect(yield* Effect.flip(refused)).toMatchObject({
            _tag: "ApiRejected",
            status: 401,
          });
        }
      }),
  );

  effectTest(
    "byName answers every listed zone of exactly the name, in the list's order, and reads no other: a zone of another name that could not be read does not fail it",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        const listed = (Id: number, Name: string, rest: object = {}) => ({
          Id,
          Name,
          Hostnames: [{ ...HOSTNAME, Value: `${Name}-${Id}.b-cdn.test` }],
          ...rest,
        });
        fake.faults.push({
          method: "GET",
          path: "/pullzone",
          status: 200,
          body: [
            listed(2101, "my-script", { OriginType: 0 }),
            listed(2102, "my-script-2", { Hostnames: [] }),
            listed(2103, "My-Script"),
            listed(2104, "my-script", { OriginType: 2, StorageZoneId: 7001 }),
            listed(2105, "a-my-script", {
              EdgeRules: [{ ...SENT_404, Guid: "not-a-uuid" }],
            }),
          ],
        });
        const found = yield* zones.byName(zoneNamed("my-script"), SCRIPT);
        expect(
          found.map((zone) => [zone.id, zone.origin.kind, zone.hostname.name]),
        ).toEqual([
          [PullZoneId.make(2101), "other", "my-script-2101.b-cdn.test"],
          [PullZoneId.make(2104), "storage", "my-script-2104.b-cdn.test"],
        ]);
        expect(fake.log.map((entry) => entry.path)).toEqual(["/pullzone"]);
      }),
  );

  effectTest(
    "a listed zone of the name that cannot be read fails the find: PullZoneUnread, or RuleUnreadable",
    () =>
      Effect.gen(function* () {
        for (const [zone, failure] of [
          [{ Name: "my-script" }, new PullZoneUnread({ missing: "id" })],
          [
            { Id: 2101, Name: "my-script" },
            new PullZoneUnread({ missing: "hostname" }),
          ],
          [
            {
              Id: 2101,
              Name: "my-script",
              Hostnames: [HOSTNAME],
              EdgeRules: [{ ...SENT_404, ActionParameter1: "words" }],
            },
            new RuleUnreadable({ kind: "404" }),
          ],
        ] as const) {
          const { fake, zones } = yield* over(MOUNT);
          fake.faults.push({
            method: "GET",
            path: "/pullzone",
            status: 200,
            body: [zone],
          });
          expect(
            yield* Effect.flip(zones.byName(zoneNamed("my-script"), SCRIPT)),
          ).toEqual(failure);
        }
      }),
  );

  effectTest(
    "a list answered as an envelope, where the spec types an array, is the kit's answer-unread failure, never an empty find",
    () =>
      Effect.gen(function* () {
        const { fake, zones } = yield* over(MOUNT);
        fake.faults.push({
          method: "GET",
          path: "/pullzone",
          status: 200,
          body: {
            Items: [],
            CurrentPage: 1,
            TotalItems: 0,
            HasMoreItems: false,
          },
        });
        expect(
          yield* Effect.flip(zones.byName(zoneNamed("my-script"), SCRIPT)),
        ).toMatchObject({
          _tag: "ApiDrift",
          status: 200,
          operation: "pullZonePublicIndexAll",
        });
      }),
  );

  describe("the three writes", () => {
    const WRITES = [
      {
        what: "add",
        route: { method: "POST", path: "/pullzone" },
        operation: "pullZonePublicAdd",
        write: (
          zones: Effect.Effect.Success<ReturnType<typeof over>>["zones"],
        ) => zones.add({ name: FRESH, storageZoneId: STORAGE }),
      },
      {
        what: "serveFrom",
        route: { method: "POST", path: READ },
        operation: "pullZonePublicUpdatePullZone",
        write: (
          zones: Effect.Effect.Success<ReturnType<typeof over>>["zones"],
        ) => zones.serveFrom(ZONE, STORAGE),
      },
      {
        what: "putRule",
        route: { method: "POST", path: RULES },
        operation: "pullZonePublicAddEdgeRule",
        write: (
          zones: Effect.Effect.Success<ReturnType<typeof over>>["zones"],
        ) => zones.putRule(ZONE, ADD_404),
      },
    ] as const;

    for (const { what, route, operation, write } of WRITES) {
      for (const [answer, fault] of [
        ["200 with no body", { status: 200 }],
        ["201 with no body", { status: 201 }],
        ["204 with no body", { status: 204 }],
        ["202 with JSON", { status: 202, body: { Id: 2100 } }],
        ["200 with JSON that is no zone", { status: 200, body: ["a list"] }],
        ["201 with JSON", { status: 201, body: { Id: 2100 } }],
      ] as const) {
        effectTest(
          `${what} answered ${answer} is done: a write the API said yes to is not reported as one that did not happen`,
          () =>
            Effect.gen(function* () {
              const { fake, zones } = yield* over(MOUNT);
              fake.faults.push({ ...route, ...fault });
              expect(yield* write(zones)).toBeUndefined();
              expect(fake.log).toHaveLength(1);
            }),
        );
      }

      effectTest(
        `${what} answered 202 with a page of text is not done: a proxy's page says nothing of the write`,
        () =>
          Effect.gen(function* () {
            const { fake, zones } = yield* over(MOUNT);
            fake.faults.push({
              ...route,
              status: 202,
              body: "<html>a page</html>",
              contentType: "text/html",
            });
            expect(yield* Effect.flip(write(zones))).toMatchObject({
              _tag: "ApiDrift",
              status: 202,
              operation,
            });
          }),
      );

      effectTest(
        `${what} refused is the API's refusal with its sentence, and a 500 is a 500`,
        () =>
          Effect.gen(function* () {
            const { fake, zones } = yield* over(MOUNT);
            fake.faults.push(
              {
                ...route,
                status: 400,
                times: 1,
                body: {
                  ErrorKey: "pullzone.refused",
                  Field: "Name",
                  Message: "Refused by the test.",
                },
              },
              { ...route, status: 500 },
            );
            expect(yield* Effect.flip(write(zones))).toMatchObject({
              _tag: "ApiRejected",
              status: 400,
              operation,
              message: "Refused by the test.",
              field: "Name",
            });
            expect(yield* Effect.flip(write(zones))).toMatchObject({
              _tag: "ApiRejected",
              status: 500,
            });
          }),
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The canaries
// ---------------------------------------------------------------------------

/**
 * **Nothing of a whole-zone answer is in a trace or in a failure.** Three
 * answers of this adapter (the read, the list, the 200 of an update) are
 * each a whole pull zone: its security key, its signing keys, its origin
 * and every rule with its parameters.
 *
 * The marked fields are the literal lists below, each name checked
 * against the generated model by its type: the lists
 * `core-storage-zones.test.ts` holds for a pull zone nested in a storage
 * zone, applied here to the zone itself, with `Certificate` and
 * `CertificateKey` on its hostnames. The marked zone holds two rules: one
 * of another's, with a canary in every marked field, and one of ours in
 * kind, with a canary in every marked field the reading does not need to
 * be what it is (its first parameter is the script's id and its pattern
 * `404`, or it would not be ours).
 *
 * Each outcome is searched where it can be read in this package: as the
 * kit describes it without strictness (`describeCause`, which is what
 * `--verbose` prints), as `Bun.inspect` shows it, as JSON, and in every
 * event of a traced transport. **The search "as the command prints it"**
 * is the command's to make, in its own test: no command sends these
 * requests yet.
 */
type WireZone = Wire<typeof PullZonePublicIndexResponseStatus200>;
type WireHostname = NonNullable<WireZone["Hostnames"]>[number];
type WireRule = NonNullable<WireZone["EdgeRules"]>[number];
type WireTrigger = NonNullable<WireRule["Triggers"]>[number];
type WireExtraAction = NonNullable<WireRule["ExtraActions"]>[number];

const ZONE_MARKED = [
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
  "UserId",
  "ErrorPageStatuspageCode",
  "LogForwardingHostname",
  "OptimizerWatermarkUrl",
  "PreloadingScreenLogoUrl",
] as const satisfies ReadonlyArray<keyof WireZone>;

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

/** Of a rule of ours in kind: every marked field but the first parameter, which is the script's id. */
const OUR_RULE_MARKED = [
  "Description",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireRule>;

const TRIGGER_MARKED = ["Parameter1"] as const satisfies ReadonlyArray<
  keyof WireTrigger
>;

/** A trigger's patterns are a list: one canary in it, on the rule that is not ours. */
const TRIGGER_PATTERNS = "PatternMatches" satisfies keyof WireTrigger;

const EXTRA_ACTION_MARKED = [
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireExtraAction>;

/** How many canaries a marked zone holds. */
const MARKS =
  ZONE_MARKED.length +
  HOSTNAME_MARKED.length +
  // Another's rule: its fields, its trigger's parameter and one pattern, its extra action's parameters.
  RULE_MARKED.length +
  TRIGGER_MARKED.length +
  1 +
  EXTRA_ACTION_MARKED.length +
  // The rule of ours in kind: the same, without its first parameter and its pattern.
  OUR_RULE_MARKED.length +
  TRIGGER_MARKED.length +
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

const MARKED_ID = PullZoneId.make(2100);
const MARKED_NAME = zoneNamed("marked-pull-zone");

/** A pull zone as the API can answer it, with a canary in every marked field. Invented ids and names. */
const markedZone = (): WireZone => ({
  Id: 2100,
  Name: "marked-pull-zone",
  StorageZoneId: 7100,
  OriginType: 2,
  Enabled: true,
  ...marks("zone", ZONE_MARKED),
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
          Type: 0,
          PatternMatchingType: 0,
          [TRIGGER_PATTERNS]: [`${CANARY}-trigger-${TRIGGER_PATTERNS}`],
          ...marks("trigger", TRIGGER_MARKED),
        },
      ],
      ExtraActions: [
        { ActionType: 16, ...marks("extra-action", EXTRA_ACTION_MARKED) },
      ],
    },
    {
      Guid: "00000000-0000-4000-8000-000000000002",
      ActionType: 21,
      ActionParameter1: String(IDS.alpha),
      Enabled: true,
      ...marks("our-rule", OUR_RULE_MARKED),
      Triggers: [
        {
          Type: 8,
          PatternMatchingType: 0,
          PatternMatches: ["404"],
          ...marks("our-trigger", TRIGGER_MARKED),
        },
      ],
      ExtraActions: [
        { ActionType: 24, ...marks("our-extra-action", EXTRA_ACTION_MARKED) },
      ],
    },
  ],
});

type Answer = "read" | "list" | "update";
const ANSWERS: ReadonlyArray<Answer> = ["read", "list", "update"];

const ROUTE = {
  read: { method: "GET", path: /^\/pullzone\/\d+$/ },
  list: { method: "GET", path: "/pullzone" },
  update: { method: "POST", path: /^\/pullzone\/\d+$/ },
} as const satisfies Record<Answer, Pick<Fault, "method" | "path">>;

/** An answer's body around a zone: the list is an array of zones, the other two are the zone. */
const bodyOf = (answer: Answer, zone: unknown): unknown =>
  answer === "list" ? [zone] : zone;

/**
 * The five ways a marked answer can fail the client, as a fault of the
 * fake for each of the three answers. `update` says what `serveFrom`
 * makes of it: an update's answer is not read, so an answer the client
 * cannot decode under a success status is a write that is done, and only
 * text is a failure.
 */
const FAILURES: ReadonlyArray<{
  readonly what: string;
  readonly update: "done" | "fails";
  readonly fault: (
    answer: Answer,
  ) => Pick<Fault, "status" | "body" | "contentType">;
}> = [
  {
    what: "a neighbouring field of the wrong type",
    update: "done",
    fault: (answer) => ({
      status: 200,
      body: bodyOf(answer, { ...markedZone(), Suspended: "a great deal" }),
    }),
  },
  {
    what: "the wrong shape whole: an envelope where an array is typed, an array where a zone is",
    update: "done",
    fault: (answer) => ({
      status: 200,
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
    update: "done",
    fault: (answer) => ({
      status: 200,
      body: bodyOf(answer, {
        ...markedZone(),
        ZoneSecurityKey: [`${CANARY}-zone-ZoneSecurityKey-in-a-list`],
      }),
    }),
  },
  {
    what: "the marked answer under a success status the spec does not declare",
    update: "done",
    fault: (answer) => ({ status: 202, body: bodyOf(answer, markedZone()) }),
  },
  {
    what: "the marked answer cut short and sent as text/plain",
    update: "fails",
    fault: (answer) => ({
      status: 200,
      body: JSON.stringify(bodyOf(answer, markedZone())).slice(0, 900),
      contentType: "text/plain",
    }),
  },
];

/** Everywhere an outcome and its exchange can be read from, as text. */
const readings = (outcome: unknown, events: ReadonlyArray<TraceEvent>) => ({
  described: describeCause(outcome),
  inspected: Bun.inspect(outcome),
  inspectedDeep: Bun.inspect(outcome, { depth: 50 }),
  json: JSON.stringify(outcome) ?? "",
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
      Schema.decodeUnknownEither(PullZonePublicIndexResponseStatus200)(
        markedZone(),
        strict,
      )._tag,
    ).toBe("Right");
    expect(
      Schema.decodeUnknownEither(PullZonePublicUpdatePullZoneResponseStatus200)(
        markedZone(),
        strict,
      )._tag,
    ).toBe("Right");
    expect(
      Schema.decodeUnknownEither(PullZonePublicIndexAllResponseStatus200)(
        [markedZone()],
        strict,
      )._tag,
    ).toBe("Right");
    expect(MARKS).toBe(33);
    expect(canaries(JSON.stringify(markedZone()))).toBe(MARKS);
    // No two canaries are one: each field has its own.
    expect(
      new Set(JSON.stringify(markedZone()).match(/CANARY-[A-Za-z0-9-]+/g)).size,
    ).toBe(MARKS);
    // The 900 characters a cut answer keeps hold canaries: the cut is no way round the search.
    expect(
      canaries(JSON.stringify(markedZone()).slice(0, 900)),
    ).toBeGreaterThan(5);
  });
});

for (const mount of MOUNTS) {
  describe(`a marked answer that is read, ${mount}`, () => {
    effectTest(
      "the zone read holds no canary, as Bun.inspect shows it or as JSON; nor does its plan, nor the trace of the three requests",
      () =>
        Effect.gen(function* () {
          const { fake, events, zones } = yield* over(mount);
          for (const answer of ANSWERS) {
            fake.faults.push({
              ...ROUTE[answer],
              status: 200,
              body: bodyOf(answer, markedZone()),
            });
          }
          const read = yield* zones.byId(MARKED_ID, SCRIPT);
          const [found] = yield* zones.byName(MARKED_NAME, SCRIPT);
          if (found === undefined) throw new Error("the zone was not found");
          expect(yield* zones.serveFrom(MARKED_ID, STORAGE)).toBeUndefined();
          // The zone was read: both of its rules, one kept as its reading and one counted.
          expect(read).toMatchObject({
            id: MARKED_ID,
            name: MARKED_NAME,
            origin: { kind: "storage" },
            rules: [{ kind: "404", script: SCRIPT.id, exact: false }],
            otherRules: 1,
          });
          expect(found).toEqual(read);
          const plan = Either.getOrThrow(
            pullZonePlan(read, Option.some(STORAGE)),
          );
          expect(plan.rules).toHaveLength(2);
          for (const value of [read, found, plan]) {
            expect(canaries(Bun.inspect(value, { depth: 50 }))).toBe(0);
            expect(canaries(Bun.inspect(value))).toBe(0);
            expect(canaries(JSON.stringify(value))).toBe(0);
          }
          expect(fake.log).toHaveLength(3);
          expect(canaries(JSON.stringify(events))).toBe(0);
        }),
    );

    effectTest(
      "the control: read by the client with nothing around it, the trace of each of the three holds canaries",
      () =>
        Effect.gen(function* () {
          const { fake, events, bare } = yield* over(mount);
          const api = yield* bare;
          for (const answer of ANSWERS) {
            fake.faults.push({
              ...ROUTE[answer],
              status: 200,
              body: bodyOf(answer, markedZone()),
            });
            const before = canaries(JSON.stringify(events));
            if (answer === "read") {
              yield* api.readZoneWhole({ path: { id: 2100 } });
            }
            if (answer === "list") yield* api.listZones({});
            if (answer === "update") {
              yield* api.updateZone({ path: { id: 2100 }, body: {} });
            }
            expect(canaries(JSON.stringify(events))).toBeGreaterThan(before);
          }
        }),
    );
  });

  describe(`a write answered with text that holds the start of a marked zone, ${mount}`, () => {
    /** A marked zone cut short, so that it is text and not JSON, under a success status the spec does not declare: the one answer a write fails on, and the client's failure keeps its text. */
    const page = {
      status: 202,
      body: JSON.stringify(markedZone()).slice(0, 900),
      contentType: "text/plain",
    } as const;
    const WRITES = [
      { what: "add", route: { method: "POST", path: "/pullzone" } },
      { what: "serveFrom", route: ROUTE.update },
      { what: "putRule", route: { method: "POST", path: RULES } },
    ] as const;

    for (const { what, route } of WRITES) {
      effectTest(
        `${what}: the failure holds no canary, described, inspected or as JSON, and the trace holds none`,
        () =>
          Effect.gen(function* () {
            const { fake, events, zones } = yield* over(mount);
            fake.faults.push({ ...route, ...page });
            const failure = yield* Effect.flip(
              what === "add"
                ? zones.add({ name: FRESH, storageZoneId: STORAGE })
                : what === "serveFrom"
                  ? zones.serveFrom(MARKED_ID, STORAGE)
                  : zones.putRule(MARKED_ID, ADD_404),
            );
            expect(failure).toMatchObject({ _tag: "ApiDrift", status: 202 });
            expect(count(readings(failure, events))).toEqual(NOWHERE);
          }),
      );

      effectTest(
        `${what}: the control, the same answer through the client with nothing around it, holds canaries in the failure itself`,
        () =>
          Effect.gen(function* () {
            const { fake, events, bare } = yield* over(mount);
            const api = yield* bare;
            fake.faults.push({ ...route, ...page });
            const failure = yield* Effect.flip(
              withApiFailures(
                what === "add"
                  ? Effect.asVoid(api.addZone({ body: { Name: "x" } }))
                  : what === "serveFrom"
                    ? Effect.asVoid(
                        api.updateZone({ path: { id: 2100 }, body: {} }),
                      )
                    : Effect.asVoid(
                        api.putEdgeRule({
                          path: { pullZoneId: 2100 },
                          body: {},
                        }),
                      ),
              ),
            );
            const found = count(readings(failure, events));
            // Not in the trace alone: the failure keeps the answer's text in its cause, which JSON shows. That is what `withoutAnswerBodies` is there for.
            expect(found.json).toBeGreaterThan(0);
            expect(found.trace).toBeGreaterThan(0);
          }),
      );
    }
  });

  for (const answer of ANSWERS) {
    describe(`a marked answer of the ${answer} that fails, ${mount}`, () => {
      for (const { what, update, fault } of FAILURES) {
        effectTest(
          `${what}: the outcome holds no canary, described, inspected or as JSON, and the trace holds none`,
          () =>
            Effect.gen(function* () {
              const { fake, events, zones } = yield* over(mount);
              fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const outcome = yield* Effect.either(
                answer === "read"
                  ? Effect.asVoid(zones.byId(MARKED_ID, SCRIPT))
                  : answer === "list"
                    ? Effect.asVoid(zones.byName(MARKED_NAME, SCRIPT))
                    : zones.serveFrom(MARKED_ID, STORAGE),
              );
              // A read never succeeds on such an answer; an update is done unless the answer is text.
              expect(Either.isLeft(outcome)).toBe(
                answer !== "update" || update === "fails",
              );
              expect(fake.log).toHaveLength(1);
              expect(
                count(
                  readings(
                    Either.isLeft(outcome) ? outcome.left : outcome.right,
                    events,
                  ),
                ),
              ).toEqual(NOWHERE);
              expect(events).toContainEqual({
                kind: "body-not-shown",
                side: "response",
              });
            }),
        );

        effectTest(
          `${what}: the control, the same answer through the client with nothing around it, holds canaries`,
          () =>
            Effect.gen(function* () {
              const { fake, events, bare } = yield* over(mount);
              const api = yield* bare;
              fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const failure = yield* Effect.flip(
                answer === "read"
                  ? Effect.asVoid(
                      withApiFailures(
                        api.readZoneWhole({ path: { id: 2100 } }),
                      ),
                    )
                  : answer === "list"
                    ? Effect.asVoid(
                        withApiFailures(
                          api.listZones({
                            query: { search: "marked-pull-zone" },
                          }),
                        ),
                      )
                    : Effect.asVoid(
                        withApiFailures(
                          api.updateZone({ path: { id: 2100 }, body: {} }),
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

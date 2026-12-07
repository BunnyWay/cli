import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { HostnameId, PullZoneId, type ZoneHostname } from "./hostname.ts";
import {
  derivedPullZoneName,
  named,
  originOf,
  type PullZoneFacts,
  PullZoneNameNotDerived,
  type PullZoneOrigin,
  PullZoneUnread,
  pullZoneFrom,
  pullZoneNameFrom,
  storageOriginIdFrom,
} from "./pull-zone.ts";
import {
  RuleUnreadable,
  ruleGuidFrom,
  ruleScriptFrom,
  scriptRule,
} from "./script-rule.ts";

const SCRIPT = Option.getOrThrow(ruleScriptFrom(1001, "my-script"));
const zoneName = (text: string) => Option.getOrThrow(pullZoneNameFrom(text));

describe("originOf", () => {
  const storage = (id: number): PullZoneOrigin => ({
    kind: "storage",
    id: Option.getOrThrow(storageOriginIdFrom(id)),
  });
  const other: PullZoneOrigin = { kind: "other" };

  test.each<[string, number | undefined, number | undefined, PullZoneOrigin]>([
    ["the storage type with a positive id", 2, 7001, storage(7001)],
    ["the storage type with an id of 1", 2, 1, storage(1)],
    ["the storage type with 0", 2, 0, other],
    ["the storage type with -1", 2, -1, other],
    ["the storage type with no id", 2, undefined, other],
    ["the storage type with an id that is no integer", 2, 7001.5, other],
    ["the edge-script type with a stale positive id", 4, 7001, other],
    ["the URL type", 0, undefined, other],
    ["the URL type with a stale positive id", 0, 7001, other],
    ["the type left out with a positive id", undefined, 7001, other],
    ["the type and the id left out", undefined, undefined, other],
    ["a type outside the list with a positive id", 9, 7001, other],
  ])("%s", (_what, type, id, expected) => {
    expect(originOf(type, id)).toEqual(expected);
  });
});

describe("pullZoneNameFrom", () => {
  test("any text but the empty one is a name: no length and no pattern is asked", () => {
    expect(pullZoneNameFrom("")).toEqual(Option.none());
    for (const text of ["a", " ", "My Zone", "x".repeat(300), "zone/../é"]) {
      expect(Option.getOrThrow(pullZoneNameFrom(text))).toBe(zoneName(text));
    }
  });
});

describe("named", () => {
  const zones = [
    { id: 1, name: "my-script" },
    { id: 2, name: "my-script-2" },
    { id: 3, name: "a-my-script" },
    { id: 4, name: "My-Script" },
    { id: 5, name: undefined },
    { id: 6, name: "my-script" },
    { id: 7, name: "" },
  ];

  test("every zone whose name is the one asked, letter for letter, in the order given", () => {
    expect(named(zones, zoneName("my-script")).map((zone) => zone.id)).toEqual([
      1, 6,
    ]);
    expect(named(zones, zoneName("My-Script")).map((zone) => zone.id)).toEqual([
      4,
    ]);
  });

  test("the start of a name, a longer name and a name in other letter case find nothing", () => {
    for (const other of ["my-scrip", "y-script", "my-script-", "MY-SCRIPT"]) {
      expect(named(zones, zoneName(other))).toEqual([]);
    }
    expect(named([], zoneName("my-script"))).toEqual([]);
  });
});

describe("derivedPullZoneName", () => {
  test.each([
    ["my-script", "my-script"],
    ["My Script", "my-script"],
    ["  spaced   out  ", "spaced-out"],
    ["a_b.c/d", "a-b-c-d"],
    ["--edges--", "edges"],
    ["Été 2026", "t-2026"],
    ["x".repeat(60), "x".repeat(40)],
    // Cut to 40 first, then trimmed: the hyphen the cut leaves at the end goes.
    [`${"a".repeat(39)} tail`, "a".repeat(39)],
    ["1001", "1001"],
  ])("%j gives %j", (scriptName, expected) => {
    expect(derivedPullZoneName(scriptName)).toEqual(
      Either.right(zoneName(expected)),
    );
  });

  test.each([
    "",
    "   ",
    "---",
    "é",
    "日本語",
    "_._",
  ])("%j leaves nothing: the failure names the key scripts.pullZones", (scriptName) => {
    const failure = Either.getOrThrow(
      Either.flip(derivedPullZoneName(scriptName)),
    );
    expect(failure).toEqual(
      new PullZoneNameNotDerived({ key: "scripts.pullZones" }),
    );
  });

  test("two names that differ only outside a-z0-9 give one name", () => {
    expect(derivedPullZoneName("my.script")).toEqual(
      derivedPullZoneName("My Script"),
    );
  });
});

describe("pullZoneFrom", () => {
  const HOSTNAME: ZoneHostname = {
    id: HostnameId.make(6001),
    name: "my-zone.b-cdn.test",
    system: true,
    managed: false,
    certified: true,
    certificateStated: true,
    forceSsl: false,
    provision: "managed",
    key: "ecdsa",
  };
  const GUID = Option.getOrThrow(
    ruleGuidFrom("00000000-0000-4000-8000-000000000001"),
  );
  const facts = (change: Partial<PullZoneFacts> = {}): PullZoneFacts => ({
    id: 2100,
    name: "my-zone",
    originType: 2,
    storageZoneId: 7001,
    hostname: Option.some(HOSTNAME),
    rules: [],
    ...change,
  });

  test("a zone is read as its id, its name, its origin, its system hostname, its rules and the script it was read for: its keys, whole", () => {
    const zone = Either.getOrThrow(
      pullZoneFrom(
        facts({
          rules: [
            { ActionType: 15, Description: "another's" },
            { ...scriptRule("404", SCRIPT), Guid: GUID },
            { ActionType: 0 },
          ],
        }),
        SCRIPT,
      ),
    );
    expect(zone).toEqual({
      id: PullZoneId.make(2100),
      name: zoneName("my-zone"),
      origin: {
        kind: "storage",
        id: Option.getOrThrow(storageOriginIdFrom(7001)),
      },
      hostname: HOSTNAME,
      rules: [
        {
          guid: GUID,
          kind: "404",
          script: SCRIPT.id,
          enabled: true,
          readOnly: false,
          exact: true,
        },
      ],
      otherRules: 2,
      readFor: SCRIPT,
    });
    expect(Object.keys(zone).sort()).toEqual([
      "hostname",
      "id",
      "name",
      "origin",
      "otherRules",
      "readFor",
      "rules",
    ]);
  });

  test.each<[string, Partial<PullZoneFacts>, "id" | "name" | "hostname"]>([
    ["no id", { id: undefined }, "id"],
    ["an id of 0", { id: 0 }, "id"],
    ["a negative id", { id: -1 }, "id"],
    ["an id that is no integer", { id: 1.5 }, "id"],
    ["no name", { name: undefined }, "name"],
    ["an empty name", { name: "" }, "name"],
    ["no system hostname", { hostname: Option.none() }, "hostname"],
    // In that order: a zone that lacks all three is said to lack its id.
    [
      "none of the three",
      { id: undefined, name: undefined, hostname: Option.none() },
      "id",
    ],
    ["no name and no hostname", { name: "", hostname: Option.none() }, "name"],
  ])("a zone with %s is PullZoneUnread, missing its %s", (_what, change, missing) => {
    expect(pullZoneFrom(facts(change), SCRIPT)).toEqual(
      Either.left(new PullZoneUnread({ missing })),
    );
  });

  test("one rule of ours in kind that cannot be read fails the zone, with the rule's kind", () => {
    expect(
      pullZoneFrom(
        facts({
          rules: [
            { ...scriptRule("404", SCRIPT), Guid: GUID },
            { ...scriptRule("POST", SCRIPT), Guid: "not-a-uuid" },
          ],
        }),
        SCRIPT,
      ),
    ).toEqual(Either.left(new RuleUnreadable({ kind: "POST" })));
  });

  test("a zone that lacks its hostname is said to before its rules are read", () => {
    expect(
      pullZoneFrom(
        facts({
          hostname: Option.none(),
          rules: [{ ...scriptRule("404", SCRIPT), Guid: "not-a-uuid" }],
        }),
        SCRIPT,
      ),
    ).toEqual(Either.left(new PullZoneUnread({ missing: "hostname" })));
  });
});

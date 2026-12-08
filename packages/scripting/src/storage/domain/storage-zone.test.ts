import { describe, expect, test } from "bun:test";
import { Either, Equal, Option, Redacted } from "effect";
import { regionCodeFrom, zoneNameFrom, zonePasswordFrom } from "./access.ts";
import { type Sha256, sha256From } from "./sha256.ts";
import {
  accessTo,
  BINDING_KEY,
  derivedZoneName,
  named,
  StorageZoneUnread,
  storageZoneFrom,
  storageZoneIdFrom,
  type ZoneFacts,
  ZoneNameNotDerived,
} from "./storage-zone.ts";

const zoneNamed = (text: string) => Either.getOrThrow(zoneNameFrom(text));

/** A password no zone has. */
const PASSWORD = zonePasswordFrom(Redacted.make("invented-zone-password"));

/** What an answer states of a zone that lacks nothing. Invented values. */
const WHOLE: ZoneFacts = {
  id: 7001,
  name: "assets",
  region: "DE",
  password: Option.some(PASSWORD),
  deleted: false,
};

describe("storageZoneIdFrom", () => {
  test.each([
    1,
    7001,
    Number.MAX_SAFE_INTEGER,
  ])("%p is a storage zone's id", (id) => {
    expect(Option.map(storageZoneIdFrom(id), Number)).toEqual(Option.some(id));
  });

  test.each([
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("%p is not", (id) => {
    expect(storageZoneIdFrom(id)).toEqual(Option.none());
  });
});

describe("named", () => {
  const zone = (name: string | undefined, deleted = false, id = 1) => ({
    id,
    name,
    deleted,
  });

  test("finds the zone whose name is the one asked, among others", () => {
    const zones = [zone("assets-old", false, 1), zone("assets", false, 2)];
    expect(named(zones, zoneNamed("assets"))).toEqual(
      Option.some(zone("assets", false, 2)),
    );
  });

  test.each([
    ["a name that starts with the one asked", "assets-more"],
    ["a name that ends with it", "my-assets"],
    ["a name that holds it", "my-assets-more"],
    ["the start of the name", "asset"],
    ["the name in other letter case", "Assets"],
    ["the name with a space after it", "assets "],
  ])("%s is not found", (_, held) => {
    expect(named([zone(held)], zoneNamed("assets"))).toEqual(Option.none());
  });

  test("a zone with no name is passed over, and no zone at all finds nothing", () => {
    expect(named([zone(undefined)], zoneNamed("assets"))).toEqual(
      Option.none(),
    );
    expect(named([], zoneNamed("assets"))).toEqual(Option.none());
  });

  test("a zone marked deleted is no match", () => {
    expect(named([zone("assets", true)], zoneNamed("assets"))).toEqual(
      Option.none(),
    );
  });

  test("a deleted zone of the name is passed over for the one that is not deleted, wherever it stands", () => {
    const live = zone("assets", false, 2);
    const gone = zone("assets", true, 1);
    expect(named([gone, live], zoneNamed("assets"))).toEqual(Option.some(live));
    expect(named([live, gone], zoneNamed("assets"))).toEqual(Option.some(live));
  });

  test("hands back the entry it was given, with whatever else it holds", () => {
    const entry = { ...zone("assets"), extra: "kept" };
    expect(Option.getOrThrow(named([entry], zoneNamed("assets")))).toBe(entry);
  });
});

describe("storageZoneFrom", () => {
  test("a zone that lacks nothing is read: the id, the name, the region in lower case, and the password as it was handed in", () => {
    const zone = Either.getOrThrow(storageZoneFrom(WHOLE));
    expect({ id: zone.id, name: zone.name, region: zone.region }).toEqual({
      id: Option.getOrThrow(storageZoneIdFrom(7001)),
      name: zoneNamed("assets"),
      region: Option.getOrThrow(regionCodeFrom("de")),
    });
    expect(zone.password).toBe(PASSWORD);
    expect(Object.keys(zone).sort()).toEqual([
      "id",
      "name",
      "password",
      "region",
    ]);
  });

  const unread = (facts: ZoneFacts) =>
    Either.getOrThrow(Either.flip(storageZoneFrom(facts)));

  test.each([
    ["no id", { ...WHOLE, id: undefined }, "id"],
    ["an id of 0", { ...WHOLE, id: 0 }, "id"],
    ["an id that is no integer", { ...WHOLE, id: 1.5 }, "id"],
    ["no name", { ...WHOLE, name: undefined }, "name"],
    ["an empty name", { ...WHOLE, name: "" }, "name"],
    ["a name with a separator", { ...WHOLE, name: "a/b" }, "name"],
    ["a name of two dots", { ...WHOLE, name: ".." }, "name"],
    ["no region", { ...WHOLE, region: undefined }, "region"],
    ["a region that is no code", { ...WHOLE, region: "Falkenstein" }, "region"],
    ["no password", { ...WHOLE, password: Option.none() }, "password"],
    ["a zone marked deleted", { ...WHOLE, deleted: true }, "deleted"],
  ] as const)("%s is StorageZoneUnread", (_, facts, missing) => {
    expect(unread(facts).missing).toBe(missing);
  });

  test("a zone marked deleted is refused as deleted, whatever else it lacks", () => {
    expect(
      unread({
        id: undefined,
        name: undefined,
        region: undefined,
        password: Option.none(),
        deleted: true,
      }),
    ).toEqual(
      new StorageZoneUnread({ zone: Option.none(), missing: "deleted" }),
    );
  });

  test("what is lacking is said in one order: the id, the name, the region, the password", () => {
    const nothing: ZoneFacts = {
      id: undefined,
      name: undefined,
      region: undefined,
      password: Option.none(),
      deleted: false,
    };
    expect(unread(nothing).missing).toBe("id");
    expect(unread({ ...nothing, id: 1 }).missing).toBe("name");
    expect(unread({ ...nothing, id: 1, name: "a" }).missing).toBe("region");
    expect(unread({ ...nothing, id: 1, name: "a", region: "de" }).missing).toBe(
      "password",
    );
  });

  test("the failure names the zone by the name asked for, or else by the answer's own when it is a zone's name, or else by none", () => {
    const lacking = { ...WHOLE, password: Option.none() };
    expect(unread(lacking).zone).toEqual(Option.some(zoneNamed("assets")));
    expect(
      Either.getOrThrow(
        Either.flip(storageZoneFrom(lacking, Option.some(zoneNamed("asked")))),
      ).zone,
    ).toEqual(Option.some(zoneNamed("asked")));
    expect(unread({ ...lacking, name: "a/b" }).zone).toEqual(Option.none());
    expect(unread({ ...lacking, name: undefined }).zone).toEqual(Option.none());
  });

  test("the failure holds the zone's name and a word, and nothing else", () => {
    const failure = unread({ ...WHOLE, region: "Falkenstein" });
    expect(Object.keys(failure).sort()).toEqual(["_tag", "missing", "zone"]);
    expect("cause" in failure && failure.cause !== undefined).toBe(false);
    expect(Bun.inspect(failure)).not.toContain("Falkenstein");
    expect(Bun.inspect(failure)).not.toContain("invented-zone-password");
  });
});

describe("accessTo", () => {
  test("is the zone's region, name and password, as they are", () => {
    const zone = Either.getOrThrow(storageZoneFrom(WHOLE));
    const access = accessTo(zone);
    expect(Object.keys(access).sort()).toEqual(["password", "region", "zone"]);
    expect(access.region).toBe(zone.region);
    expect(access.zone).toBe(zone.name);
    expect(access.password).toBe(zone.password);
    expect(Equal.equals(access.password, PASSWORD)).toBe(true);
  });
});

describe("derivedZoneName", () => {
  /**
   * Digests computed outside this code, with `printf '%s' <id> | shasum -a 256`:
   * of the invented account id `account-1234`, and of `compte-é-日本`,
   * whose UTF-8 bytes are more than its characters.
   */
  const digest = (hex: string): Sha256 => Option.getOrThrow(sha256From(hex));
  const ASCII = digest(
    "92d2a5e676c0a766ba031bca038f3750678dd9614836cb890c009af2fa04628a",
  );
  const MULTI_BYTE = digest(
    "7e3baf57d9d6b6422d1ac9fc7f718873d8c097b7d7645a89246a83b502054e4b",
  );

  const derived = (scriptName: string, account: Sha256 = ASCII) =>
    Either.getOrThrow(derivedZoneName(account, scriptName));

  test("is sz-, the first 8 characters of the digest in lower case, a hyphen and the slug", () => {
    expect(`${derived("my-script")}`).toBe("sz-92d2a5e6-my-script");
    expect(`${derived("my-script", MULTI_BYTE)}`).toBe("sz-7e3baf57-my-script");
    // The context's digest is held in upper case: the name is in lower case all the same.
    expect(`${ASCII}`.slice(0, 8)).toBe("92D2A5E6");
  });

  test("is a zone's name, the same brand a configured one is", () => {
    expect(derived("my-script")).toBe(zoneNamed("sz-92d2a5e6-my-script"));
  });

  test.each([
    ["lower case", "My-Script", "my-script"],
    ["a run of other characters is one hyphen", "my  __  script", "my-script"],
    ["a dot and a slash are other characters", "my.script/v2", "my-script-v2"],
    ["letters outside a to z are other characters", "café-日本-x", "caf-x"],
    ["hyphens are trimmed at both ends", "--my-script--", "my-script"],
    [
      "other characters at both ends are trimmed",
      "  (my script)  ",
      "my-script",
    ],
    ["digits are kept", "v2-2026", "v2-2026"],
    ["one character", "a", "a"],
  ])("the slug: %s", (_, scriptName, slug) => {
    expect(`${derived(scriptName)}`).toBe(`sz-92d2a5e6-${slug}`);
  });

  test("the slug is cut to 40 characters, and a hyphen the cut leaves at the end is trimmed after it", () => {
    expect(`${derived("a".repeat(41))}`).toBe(`sz-92d2a5e6-${"a".repeat(40)}`);
    expect(`${derived("a".repeat(40))}`).toBe(`sz-92d2a5e6-${"a".repeat(40)}`);
    // The 40th character is the hyphen: cut first, then trimmed, so 39 are left.
    expect(`${derived(`${"a".repeat(39)}-b`)}`).toBe(
      `sz-92d2a5e6-${"a".repeat(39)}`,
    );
    // A leading run is replaced before the cut, and trimmed after it: the cut counts its hyphen.
    expect(`${derived(`!!${"a".repeat(45)}`)}`).toBe(
      `sz-92d2a5e6-${"a".repeat(39)}`,
    );
  });

  test("two names that differ only outside a-z0-9 derive one name, and two accounts derive two", () => {
    expect(derived("my script")).toBe(derived("My_Script"));
    expect(derived("my-script")).not.toBe(derived("my-script", MULTI_BYTE));
  });

  test.each([
    "",
    "   ",
    "---",
    "日本語",
    "!?",
  ])("%p gives no slug: the failure names the key to set", (scriptName) => {
    const failure = Either.getOrThrow(
      Either.flip(derivedZoneName(ASCII, scriptName)),
    );
    expect(failure).toEqual(
      new ZoneNameNotDerived({ key: "scripts.assets.binding" }),
    );
    expect(BINDING_KEY).toBe("scripts.assets.binding");
  });
});

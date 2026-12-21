/**
 * Names for ids: which values are ids already, how a name picks its row, and
 * how the list is read (narrowed by its search parameter, page by page, once
 * per name). Over a fake `Api` port, so no HTTP.
 */
import { Effect, Exit } from "effect";
import { describe, expect, test } from "vitest";
import { type ApiCall, apiFake } from "./api.ts";
import { findCommand } from "./catalogue.ts";
import { CommandInputError } from "./input.ts";
import {
  asId,
  describeLookup,
  hasNames,
  idOf,
  isName,
  lookupBrand,
  makeNameCache,
  matchName,
  type NameCache,
  resolveName,
  resolveNames,
} from "./lookup.ts";

const dnsZones = lookupBrand("DnsZoneId");
const pullZones = lookupBrand("PullZoneId");
const databases = lookupBrand("DatabaseId");
if (!dnsZones || !pullZones || !databases) throw new Error("The IR has no lookups: run pnpm generate");

/** Resolve over a fake API answering every call with `answer`, and the calls it got. */
const resolve = async (
  brand: string,
  value: unknown,
  answer: (command: string, params: Record<string, unknown>) => unknown,
  cache: NameCache = makeNameCache(),
) => {
  const calls: Array<ApiCall> = [];
  const layer = apiFake(
    (command, invocation) => Effect.succeed(answer(command, invocation.params as Record<string, unknown>)),
    calls,
  );
  const exit = await Effect.runPromiseExit(resolveName(brand, value, cache).pipe(Effect.provide(layer)));
  return { exit, calls };
};

const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) throw new Error(`Expected a failure, got ${String(exit.value)}`);
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error;
  if (!(error instanceof CommandInputError)) throw new Error(`Expected an input error, got ${String(exit.cause)}`);
  return { message: error.message, hint: error.hint };
};

const page = (rows: ReadonlyArray<Record<string, unknown>>, more = false) => ({
  Items: rows,
  CurrentPage: 1,
  TotalItems: rows.length,
  HasMoreItems: more,
});

describe("matching a name", () => {
  const rows = [
    { Id: 1, Domain: "example.com" },
    { Id: 2, Domain: "Example.org" },
    { Id: 3, Domain: "EXAMPLE.org" },
    { Id: 4, Domain: "shop.example" },
  ];

  test("exactly its name", () => {
    expect(matchName(dnsZones.lookup, rows, "example.com")).toBe(1);
  });

  test("ignoring case, when only one row has it that way", () => {
    expect(matchName(dnsZones.lookup, rows, "SHOP.example")).toBe(4);
  });

  test("an exact match wins over case-insensitive ones", () => {
    expect(matchName(dnsZones.lookup, rows, "Example.org")).toBe(2);
  });

  test("several matches is an error that lists them", () => {
    expect(() => matchName(dnsZones.lookup, rows, "example.ORG")).toThrow(
      '"example.ORG" matches 2 DNS zones: Example.org (2), EXAMPLE.org (3)',
    );
    expect(() => matchName(dnsZones.lookup, [rows[0], rows[0]].filter(Boolean) as typeof rows, "example.com")).toThrow(
      /matches 2 DNS zones/,
    );
  });

  test("no match is an error with a hint at the list", () => {
    try {
      matchName(dnsZones.lookup, rows, "nope.example");
      throw new Error("matched");
    } catch (error) {
      expect(error).toBeInstanceOf(CommandInputError);
      expect((error as CommandInputError).message).toBe('No DNS zone named "nope.example"');
      expect((error as CommandInputError).hint).toBe(
        "Run `bunny dns zones list` to see them, or pass the DNS zone's id.",
      );
    }
  });
});

describe("ids pass through", () => {
  test("a whole number, or its digits, is an id of an integer brand", () => {
    expect(asId(pullZones, 7)).toBe(7);
    expect(asId(pullZones, "7")).toBe(7);
    expect(asId(pullZones, "my-zone")).toBeUndefined();
    expect(idOf("PullZoneId", " 12 ")).toBe(12);
    expect(isName("PullZoneId", "12")).toBe(false);
    expect(isName("PullZoneId", "my-zone")).toBe(true);
  });

  test("a string brand's ids are what its pattern says", () => {
    expect(asId(databases, "db_01KBHT023B5V2FN37S044S4GXE")).toBe("db_01KBHT023B5V2FN37S044S4GXE");
    expect(isName("DatabaseId", "shop")).toBe(true);
  });

  test("a brand without a lookup takes no names", () => {
    expect(lookupBrand("DnsRecordId")).toBeUndefined();
    expect(isName("DnsRecordId", "www")).toBe(false);
    expect(describeLookup("DnsZoneId")).toBe("The DNS zone's id, or its Domain");
  });

  test("an id never reaches the API", async () => {
    const { exit, calls } = await resolve("PullZoneId", "42", () => {
      throw new Error("no call expected");
    });
    expect(exit).toEqual(Exit.succeed(42));
    expect(calls).toEqual([]);
  });
});

describe("reading the list", () => {
  test("narrowed by its search parameter", async () => {
    const { exit, calls } = await resolve("DnsZoneId", "example.com", () =>
      page([
        { Id: 9, Domain: "shop.example.com" },
        { Id: 7, Domain: "example.com" },
      ]),
    );
    expect(exit).toEqual(Exit.succeed(7));
    expect(calls).toEqual([
      { command: "dns.zones.list", invocation: { params: { search: "example.com", page: 1, perPage: 100 } } },
    ]);
  });

  test("a list that answers with an array is read once", async () => {
    const { exit, calls } = await resolve("PullZoneId", "assets", () => [
      { Id: 1, Name: "assets-old" },
      { Id: 2, Name: "assets" },
    ]);
    expect(exit).toEqual(Exit.succeed(2));
    expect(calls).toEqual([{ command: "pullzones.list", invocation: { params: { search: "assets" } } }]);
  });

  test("page by page until the name is found or the pages end", async () => {
    const pages: Record<number, unknown> = {
      1: page(
        Array.from({ length: 100 }, (_, index) => ({ Id: index + 1, Domain: `zone${index}.example` })),
        true,
      ),
      2: page([{ Id: 500, Domain: "example.com" }], false),
    };
    const { exit, calls } = await resolve("DnsZoneId", "example.com", (_, params) => pages[params.page as number]);
    expect(exit).toEqual(Exit.succeed(500));
    expect(calls.map((call) => call.invocation.params.page)).toEqual([1, 2]);
  });

  test("a string id's name is found the same way", async () => {
    const { exit } = await resolve("DatabaseId", "shop", () => page([{ Id: "db_01SHOP", Name: "shop" }]));
    expect(exit).toEqual(Exit.succeed("db_01SHOP"));
  });

  test("cursor by cursor, for a list that pages that way", async () => {
    const pages: Record<string, unknown> = {
      first: { items: [{ id: "a1", name: "web" }], cursor: "c2" },
      c2: { items: [{ id: "a2", name: "shop" }], cursor: null },
    };
    const { exit, calls } = await resolve(
      "AppId",
      "shop",
      (_, params) => pages[(params.nextCursor as string) ?? "first"],
    );
    expect(exit).toEqual(Exit.succeed("a2"));
    expect(calls.map((call) => call.invocation.params)).toEqual([{ limit: 100 }, { limit: 100, nextCursor: "c2" }]);
  });

  test("a string id with no shape of its own is told from a name by the list: an id wins", async () => {
    const rows = {
      items: [
        { id: "shop", name: "web" },
        { id: "x9", name: "shop" },
      ],
    };
    expect((await resolve("AppId", "shop", () => rows)).exit).toEqual(Exit.succeed("shop"));
    expect((await resolve("AppId", "web", () => rows)).exit).toEqual(Exit.succeed("shop"));
    expect((await resolve("AppId", "x9", () => rows)).exit).toEqual(Exit.succeed("x9"));
  });

  test("no such name fails with a hint, and several fail listing them", async () => {
    const missing = await resolve("PullZoneId", "nope", () => [{ Id: 1, Name: "assets" }]);
    expect(failureOf(missing.exit)).toEqual({
      message: 'No pull zone named "nope"',
      hint: "Run `bunny pullzones list` to see them, or pass the pull zone's id.",
    });
    const several = await resolve("PullZoneId", "Assets", () => [
      { Id: 1, Name: "assets" },
      { Id: 2, Name: "ASSETS" },
    ]);
    expect(failureOf(several.exit).message).toBe('"Assets" matches 2 pull zones: assets (1), ASSETS (2)');
  });

  test("a name is looked up once per cache", async () => {
    const cache = makeNameCache();
    const answer = () => [{ Id: 2, Name: "assets" }];
    expect((await resolve("PullZoneId", "assets", answer, cache)).calls).toHaveLength(1);
    expect((await resolve("PullZoneId", "assets", answer, cache)).calls).toHaveLength(0);
  });
});

describe("a command's parameters", () => {
  const records = findCommand("dns.records.list");
  if (!records) throw new Error("no dns.records.list");

  test("only id parameters given by name are looked up; the rest is untouched", async () => {
    const invocation = { params: { zoneId: "example.com", page: 2 } };
    expect(hasNames(records, invocation)).toBe(true);
    expect(hasNames(records, { params: { zoneId: 7 } })).toBe(false);
    const layer = apiFake(() => Effect.succeed(page([{ Id: 7, Domain: "example.com" }])));
    const resolved = await Effect.runPromise(resolveNames(records, invocation).pipe(Effect.provide(layer)));
    expect(resolved).toEqual({ params: { zoneId: 7, page: 2 } });
  });
});

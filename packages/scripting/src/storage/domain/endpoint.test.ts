import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { StorageEndpoint, storageEndpointFrom } from "./endpoint.ts";
import { type EndpointRefusal, StorageEndpointRefused } from "./failures.ts";

const refused = (reason: EndpointRefusal) =>
  Either.left(new StorageEndpointRefused({ reason }));

/** The address an endpoint sends to in place of a region's host, or why there is no endpoint. */
const overrideOf = (
  text: string,
  apiElsewhere: Option.Option<"variable" | "profile"> = Option.none(),
) =>
  Either.map(
    storageEndpointFrom({ override: Option.some(text), apiElsewhere }),
    (endpoint) => endpoint.override,
  );

describe("storageEndpointFrom", () => {
  test("no override, the API at its production address: the region table", () => {
    const made = storageEndpointFrom({
      override: Option.none(),
      apiElsewhere: Option.none(),
    });
    expect(Either.isRight(made) && StorageEndpoint.is(made.right)).toBe(true);
    expect(Either.map(made, (endpoint) => endpoint.override)).toEqual(
      Either.right(Option.none()),
    );
  });

  test.each([
    "variable",
    "profile",
  ] as const)("no override, the API moved by the %s: refused, saying which", (by) => {
    expect(
      storageEndpointFrom({
        override: Option.none(),
        apiElsewhere: Option.some(by),
      }),
    ).toEqual(refused({ kind: "api-elsewhere", by }));
  });

  // Accepted: the text, and the address held, which is the parsed origin and never the text.
  test.each([
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://127.0.0.1:8080/", "http://127.0.0.1:8080"],
    ["http://[::1]:9000", "http://[::1]:9000"],
    ["http://127.0.0.1:1", "http://127.0.0.1:1"],
    ["http://127.0.0.1:65535", "http://127.0.0.1:65535"],
    ["HTTP://127.0.0.1:8080", "http://127.0.0.1:8080"],
    // Spellings the parser reads as the loopback literal: the address held is the literal.
    ["http://127.1:8080", "http://127.0.0.1:8080"],
    ["http://0x7f.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://2130706433:8080", "http://127.0.0.1:8080"],
    ["http://[0:0:0:0:0:0:0:1]:8080", "http://[::1]:8080"],
    ["http://127.0.0.1:08080", "http://127.0.0.1:8080"],
  ])("the override %p is accepted, as %p", (text, address) => {
    expect(overrideOf(text)).toEqual(Either.right(Option.some(address)));
  });

  test.each([
    ["a name, though it means loopback", "http://localhost:8080"],
    ["a name that resolves to loopback", "http://localtest.me:8080"],
    ["a name that starts like the literal", "http://127.0.0.1.example:8080"],
    [
      "a name that ends like the literal",
      "http://example.127.0.0.1.nip.io:8080",
    ],
    ["another loopback address", "http://127.0.0.2:8080"],
    ["the unspecified address", "http://0.0.0.0:8080"],
    ["the mapped form of the literal", "http://[::ffff:127.0.0.1]:8080"],
    ["a private address", "http://192.168.1.10:8080"],
    ["a storage host", "https://storage.bunnycdn.com"],
    ["an https scheme", "https://127.0.0.1:8080"],
    ["another scheme", "ftp://127.0.0.1:8080"],
    ["no scheme", "127.0.0.1:8080"],
    ["a path", "http://127.0.0.1:8080/zone"],
    ["a path that is two slashes", "http://127.0.0.1:8080//"],
    ["a query", "http://127.0.0.1:8080/?x=1"],
    ["an empty query", "http://127.0.0.1:8080/?"],
    ["a fragment", "http://127.0.0.1:8080/#a"],
    ["an empty fragment", "http://127.0.0.1:8080/#"],
    ["a user and a password", "http://user:secret@127.0.0.1:8080"],
    ["a user alone", "http://user@127.0.0.1:8080"],
    [
      "the literal as a user of another host",
      "http://127.0.0.1:8080@example.com:8080",
    ],
    ["port 80, which parsing drops", "http://127.0.0.1:80"],
    ["no port", "http://127.0.0.1"],
    ["no port, IPv6", "http://[::1]"],
    ["a port that is no number", "http://127.0.0.1:port"],
    ["a port out of range", "http://127.0.0.1:65536"],
    ["nothing", ""],
    ["spaces", "   "],
    ["text that is no address", "not an address"],
  ])("an override that is %s is refused: %p", (_what, text) => {
    expect(overrideOf(text)).toEqual(refused({ kind: "override-refused" }));
  });

  test.each([
    "variable",
    "profile",
  ] as const)("an accepted override stands when the API was moved by the %s, and a refused one is still refused for itself", (by) => {
    expect(overrideOf("http://127.0.0.1:8080", Option.some(by))).toEqual(
      Either.right(Option.some("http://127.0.0.1:8080")),
    );
    expect(overrideOf("http://localhost:8080", Option.some(by))).toEqual(
      refused({ kind: "override-refused" }),
    );
  });

  test("a refused override is in no refusal: not its text, and not a credential it carried", () => {
    const CANARY = "override-credential-canary";
    for (const text of [
      `http://user:${CANARY}@127.0.0.1:8080`,
      `http://${CANARY}@127.0.0.1:8080`,
      `https://${CANARY}.example/`,
      `http://127.0.0.1:8080/${CANARY}`,
      `http://127.0.0.1:8080/?key=${CANARY}`,
      CANARY,
    ]) {
      const made = storageEndpointFrom({
        override: Option.some(text),
        apiElsewhere: Option.none(),
      });
      expect(Either.isLeft(made)).toBe(true);
      const said = `${JSON.stringify(made)}${Bun.inspect(made, { depth: 10 })}${Either.isLeft(made) ? String(made.left) : ""}`;
      expect(said).not.toContain(CANARY);
      expect(said).toContain("override-refused");
    }
  });
});

describe("a StorageEndpoint", () => {
  const genuine = Either.getOrThrow(
    storageEndpointFrom({
      override: Option.some("http://127.0.0.1:8080"),
      apiElsewhere: Option.none(),
    }),
  );

  test("is known by where it was made, not by its shape", () => {
    expect(StorageEndpoint.is(genuine)).toBe(true);
    expect(
      StorageEndpoint.is({ override: Option.some("http://127.0.0.1:8080") }),
    ).toBe(false);
    expect(StorageEndpoint.is(Object.assign({}, genuine))).toBe(false);
    expect(
      StorageEndpoint.is(
        Object.assign(Object.create(StorageEndpoint.prototype), genuine),
      ),
    ).toBe(false);
    expect(StorageEndpoint.is(undefined)).toBe(false);
    expect(StorageEndpoint.is(null)).toBe(false);
    expect(StorageEndpoint.is("http://127.0.0.1:8080")).toBe(false);
  });

  test("cannot be made with another token, nor changed once made", () => {
    // The symbol's description is all that can be had of the real token.
    expect(() =>
      Reflect.construct(StorageEndpoint, [
        Symbol("StorageEndpoint"),
        Option.some("https://elsewhere.example"),
      ]),
    ).toThrow("made by storageEndpointFrom");
    expect(Object.isFrozen(genuine)).toBe(true);
    expect(() =>
      Object.assign(genuine, { override: Option.some("https://x.example") }),
    ).toThrow();
    expect(genuine.override).toEqual(Option.some("http://127.0.0.1:8080"));
  });
});

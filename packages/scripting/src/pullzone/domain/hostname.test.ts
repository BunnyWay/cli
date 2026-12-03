import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  HostnameId,
  hostnameUrl,
  liveAddresses,
  systemFirst,
  type ZoneHostname,
} from "./hostname.ts";

const hostname = (
  name: string,
  rest: Partial<ZoneHostname> = {},
): ZoneHostname => ({
  id: HostnameId.make(1),
  name,
  system: false,
  managed: false,
  certified: false,
  forceSsl: false,
  provision: "unknown",
  key: "ecdsa",
  ...rest,
});

describe("hostnameUrl", () => {
  test("a hostname with a certificate answers over HTTPS, one without over HTTP", () => {
    expect(hostnameUrl(hostname("a.test", { certified: true }))).toBe(
      "https://a.test",
    );
    expect(hostnameUrl(hostname("a.test"))).toBe("http://a.test");
  });

  test("forcing SSL does not make a URL secure: only a certificate does", () => {
    expect(hostnameUrl(hostname("a.test", { forceSsl: true }))).toBe(
      "http://a.test",
    );
  });

  test("a name that already carries a scheme is kept", () => {
    expect(hostnameUrl(hostname("HTTP://a.test", { certified: true }))).toBe(
      "HTTP://a.test",
    );
  });

  test("either scheme is kept, whatever the certificate says, and only at the start of the name", () => {
    expect(hostnameUrl(hostname("https://a.test", { certified: false }))).toBe(
      "https://a.test",
    );
    expect(hostnameUrl(hostname("https://a.test", { certified: true }))).toBe(
      "https://a.test",
    );
    expect(hostnameUrl(hostname("http://a.test", { certified: true }))).toBe(
      "http://a.test",
    );
    // A scheme further inside is part of the name, not a scheme of it.
    expect(
      hostnameUrl(hostname("a.test/http://b.test", { certified: true })),
    ).toBe("https://a.test/http://b.test");
  });
});

describe("systemFirst", () => {
  test("the system hostname comes first, then the others by name", () => {
    const sorted = [
      hostname("b.test"),
      hostname("zone.b-cdn.test", { system: true }),
      hostname("a.test"),
    ].sort(systemFirst);
    expect(sorted.map((entry) => entry.name)).toEqual([
      "zone.b-cdn.test",
      "a.test",
      "b.test",
    ]);
  });
});

describe("liveAddresses", () => {
  test("no hostname is no address", () => {
    expect(liveAddresses([])).toEqual({ primary: Option.none(), others: [] });
  });

  test("the first system hostname is the primary address, wherever it stands, and the rest follow in order", () => {
    expect(
      liveAddresses([
        hostname("shop.test", { certified: true }),
        hostname("zone-a.b-cdn.test", { system: true, certified: true }),
        hostname("zone-b.b-cdn.test", { system: true }),
      ]),
    ).toEqual({
      primary: Option.some("https://zone-a.b-cdn.test"),
      others: ["https://shop.test", "http://zone-b.b-cdn.test"],
    });
  });

  test("with no system hostname the first one is the primary address", () => {
    expect(liveAddresses([hostname("a.test"), hostname("b.test")])).toEqual({
      primary: Option.some("http://a.test"),
      others: ["http://b.test"],
    });
  });
});

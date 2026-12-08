import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  type AttachedHostname,
  attachedTo,
  cnameTargetOf,
  type DomainName,
  domainNameFrom,
  HostnameId,
  hostnameUrl,
  listedUrl,
  liveAddresses,
  PullZoneId,
  type RemovableHostname,
  removable,
  spentHostname,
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
  certificateStated: true,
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

const ZONE = PullZoneId.make(7);

const named = (text: string): DomainName =>
  Option.getOrThrow(domainNameFrom(text));

describe("a domain name", () => {
  for (const [typed, name] of [
    ["shop.example.com", "shop.example.com"],
    ["  shop.example.com\t", "shop.example.com"],
    ["https://shop.example.com", "shop.example.com"],
    ["HTTP://shop.example.com", "shop.example.com"],
    ["shop.example.com///", "shop.example.com"],
    [" https://Shop.Example.com/ ", "Shop.Example.com"],
    // Only at the start, and once: what follows is the name, whatever it looks like.
    ["https://http://shop.example.com", "http://shop.example.com"],
    ["shop.example.com/path/", "shop.example.com/path"],
    ["*.example.com", "*.example.com"],
  ] as const) {
    test(`${JSON.stringify(typed)} is ${name}, in the spelling given`, () => {
      expect(Option.map(domainNameFrom(typed), String)).toEqual(
        Option.some(name),
      );
    });
  }

  for (const typed of [
    "",
    "   ",
    "https://",
    " http:// ",
    "///",
    "https:////",
  ]) {
    test(`${JSON.stringify(typed)} leaves no name`, () => {
      expect(domainNameFrom(typed)).toEqual(Option.none());
    });
  }
});

describe("attachedTo", () => {
  const entries = [
    hostname("zone.b-cdn.test", { id: HostnameId.make(1), system: true }),
    hostname("Shop.example.com", { id: HostnameId.make(2) }),
    hostname("other.example.com", { id: HostnameId.make(3) }),
  ];

  test("finds the zone's entry without regard to case, and keeps the spelling typed", () => {
    const found = Option.getOrThrow(
      attachedTo(ZONE, entries, named("SHOP.example.COM")),
    );
    expect(found.zone).toBe(ZONE);
    expect(found.entry).toBe(entries[1] as ZoneHostname);
    expect(String(found.name)).toBe("SHOP.example.COM");
  });

  for (const absent of [
    "hop.example.com",
    "shop.example.co",
    "shop.example.com.",
    "x.shop.example.com",
  ]) {
    test(`${absent} is not a name the zone has: nothing is attached`, () => {
      expect(attachedTo(ZONE, entries, named(absent))).toEqual(Option.none());
    });
  }

  test("a zone with no hostname attaches nothing", () => {
    expect(attachedTo(ZONE, [], named("shop.example.com"))).toEqual(
      Option.none(),
    );
  });
});

describe("removable", () => {
  const entries = [
    hostname("zone.b-cdn.test", { id: HostnameId.make(1), system: true }),
    hostname("shop.example.com", { id: HostnameId.make(2) }),
  ];

  test("a custom hostname can be removed, and the value holds what was attached", () => {
    const attached = Option.getOrThrow(
      attachedTo(ZONE, entries, named("shop.example.com")),
    );
    expect(Either.getOrThrow(removable(attached)).attached).toBe(attached);
  });

  test("the zone's system hostname cannot: SystemHostnameNotRemovable, naming it as typed", () => {
    const attached = Option.getOrThrow(
      attachedTo(ZONE, entries, named("ZONE.b-cdn.test")),
    );
    const refused = Either.flip(removable(attached));
    expect(Either.getOrThrow(refused)).toMatchObject({
      _tag: "SystemHostnameNotRemovable",
      name: "ZONE.b-cdn.test",
    });
  });
});

describe("listedUrl", () => {
  for (const [stated, certified, forceSsl, scheme] of [
    [true, true, false, "https"],
    [true, true, true, "https"],
    [true, false, false, "http"],
    // The API says there is no certificate: forcing SSL does not make the listing say otherwise.
    [true, false, true, "http"],
    // The API does not say: forcing SSL decides.
    [false, false, true, "https"],
    [false, false, false, "http"],
  ] as const) {
    test(`certificate ${stated ? (certified ? "stated, present" : "stated, absent") : "not stated"}, force SSL ${forceSsl ? "on" : "off"}: ${scheme}`, () => {
      expect(
        listedUrl(
          hostname("a.test", {
            certificateStated: stated,
            certified,
            forceSsl,
          }),
        ),
      ).toBe(`${scheme}://a.test`);
    });
  }

  test("a name that already carries a scheme is kept", () => {
    expect(
      listedUrl(hostname("http://a.test", { certified: true, forceSsl: true })),
    ).toBe("http://a.test");
  });

  test("where the API does not state a certificate, the listing and hostnameUrl disagree on a hostname that forces SSL", () => {
    const unstated = hostname("a.test", {
      certificateStated: false,
      forceSsl: true,
    });
    expect([listedUrl(unstated), hostnameUrl(unstated)]).toEqual([
      "https://a.test",
      "http://a.test",
    ]);
  });
});

describe("cnameTargetOf", () => {
  test("the system hostname, wherever it stands, without its scheme", () => {
    expect(
      cnameTargetOf([
        hostname("shop.example.com"),
        hostname("HTTPS://zone.b-cdn.test", { system: true }),
        hostname("second.b-cdn.test", { system: true }),
      ]),
    ).toEqual(Option.some("zone.b-cdn.test"));
  });

  test("a zone without a system hostname has no target, whatever else it holds", () => {
    expect(cnameTargetOf([hostname("shop.example.com")])).toEqual(
      Option.none(),
    );
    expect(cnameTargetOf([])).toEqual(Option.none());
  });
});

describe("the values only this module makes", () => {
  const entries = [
    hostname("zone.b-cdn.test", { id: HostnameId.make(1), system: true }),
    hostname("shop.example.com", { id: HostnameId.make(2) }),
  ];
  const attached = Option.getOrThrow(
    attachedTo(ZONE, entries, named("shop.example.com")),
  );
  const system = Option.getOrThrow(
    attachedTo(ZONE, entries, named("zone.b-cdn.test")),
  );
  const custom = Either.getOrThrow(removable(attached));

  test("a copy the compiler lets through is refused where it is spent: Object.assign with another zone, and a removable hostname pointed at the system one", () => {
    expect(spentHostname(attached)).toBe(attached);
    expect(spentHostname(custom)).toBe(custom);
    // Neither line needs a cast or `any`, which is why the check is at run time.
    const otherZone = Object.assign({}, attached, { zone: PullZoneId.make(8) });
    const forged = Object.assign({}, custom, { attached: system });
    // `removable` takes what is typed as attached, and a copy is: the removable hostname it makes is genuine, and carries a forgery.
    const carrying = Either.getOrThrow(removable(Object.assign({}, attached)));
    for (const copy of [otherZone, forged, carrying]) {
      expect(() => spentHostname(copy)).toThrow(
        "a hostname that the pull-zone domain did not make",
      );
    }
  });

  test("a copy made by a spread is not one: the zone, the entry, the name and what is removable cannot be swapped", () => {
    // Each line is a compile error; the test fails to typecheck the day one of them is not.
    // @ts-expect-error a spread copy with another zone is not an AttachedHostname
    const otherZone: AttachedHostname = {
      ...attached,
      zone: PullZoneId.make(8),
    };
    // @ts-expect-error nor with another name
    const otherName: AttachedHostname = { ...attached, name: named("x.test") };
    // @ts-expect-error nor with another entry
    const otherEntry: AttachedHostname = { ...attached, entry: system.entry };
    // @ts-expect-error a removable hostname cannot be pointed at the system one
    const forged: RemovableHostname = { ...custom, attached: system };
    // @ts-expect-error and neither is built from its fields
    const literal: AttachedHostname = {
      zone: ZONE,
      entry: system.entry,
      name: named("x.test"),
    };
    expect([otherZone, otherName, otherEntry, forged, literal].length).toBe(5);
  });

  test("an instance is frozen: assigning over a field in place changes nothing", () => {
    expect(Object.isFrozen(attached)).toBe(true);
    expect(Object.isFrozen(custom)).toBe(true);
    expect(() => Object.assign(custom, { attached: system })).toThrow();
    expect(custom.attached).toBe(attached);
  });

  test("their constructors refuse a token that is not the module's own", () => {
    const Attached = attached.constructor as new (
      ...args: unknown[]
    ) => unknown;
    const Removable = custom.constructor as new (...args: unknown[]) => unknown;
    expect(() => new Attached(Symbol("made"), ZONE, system.entry, "x")).toThrow(
      "made by attachedTo",
    );
    expect(() => new Removable(Symbol("made"), system)).toThrow(
      "made by removable",
    );
  });
});

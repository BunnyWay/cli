import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { seedState } from "@bunny.net/scripting/testing";
import {
  ALLOWED_CONFIG_KEYS,
  ALLOWED_HOSTNAMES,
  DERIVED_ZONE_NAMES,
  isReservedDomain,
  renderFinding,
  type ScanPattern,
  SEEDED_RULE_GUIDS,
  scanFiles,
  scannedFiles,
  scanText,
} from "./scan.ts";

/**
 * Offenders are assembled here from pieces, so this file holds nothing a
 * secret scanner, or the scan itself, would stop on.
 */
const dashes = "-".repeat(5);
const hex = (length: number) => "0123456789abcdef".repeat(8).slice(0, length);
const dotted = (...parts: Array<string | number>) => parts.join(".");
const uuid = [hex(8), hex(4), hex(4), hex(4), hex(12)].join("-");
const base36 = (length: number) =>
  "k3x9q0z7m2v8b1n6c4j5h".repeat(4).slice(0, length);
const base32 = (length: number) =>
  "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43UOV3HO6DZPI".repeat(2).slice(0, length);
const base64 = (length: number) =>
  "QWxhZGRpbjpvcGVuIHNlc2FtZQ".repeat(4).slice(0, length);

function patternsIn(text: string): ScanPattern[] {
  return [...new Set(scanText(text).map((finding) => finding.pattern))].sort();
}

describe("the scan finds each planted offender", () => {
  const planted: Array<[string, ScanPattern, string]> = [
    [
      "a PEM opening marker",
      "pem-marker",
      `${dashes}BEGIN CERTIFICATE${dashes}`,
    ],
    ["a PEM closing marker", "pem-marker", `${dashes}END PRIVATE KEY${dashes}`],
    ["32 hexadecimal characters", "hex-run", hex(32)],
    ["upper-case hexadecimal", "hex-run", hex(40).toUpperCase()],
    ["40 base64 characters", "base64-run", base64(40)],
    ["padded base64", "base64-run", `${base64(42)}==`],
    // Long runs in one case, which a mixed-case rule lets through.
    ["31 hexadecimal characters", "long-token", hex(31)],
    ["39 base64 characters", "long-token", base64(39)],
    ["64 lower-case base36 characters", "long-token", base36(64)],
    ["52 upper-case base32 characters", "long-token", base32(52)],
    ["two UUIDs joined", "long-token", `${uuid}-${uuid}`],
    [
      "two UUIDs joined, upper-case",
      "long-token",
      `${uuid}${uuid}`.toUpperCase(),
    ],
    [
      "a UUID missing a dash, with more groups",
      "long-token",
      `${hex(8)}${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}-${hex(4)}`,
    ],
    ["a 24-character token with a digit", "long-token", base36(24)],
    [
      "a 13-digit number in a long slug",
      "long-token",
      `order-reference-number-${"1234567890123"}`,
    ],
    [
      "44 letters in one case",
      "long-token",
      "abcdefghijklmnopqrstuv".repeat(2),
    ],
    [
      "a hostname followed by an underscore",
      "hostname",
      `${dotted("shop", "customer-site", "io")}_backup`,
    ],
    [
      "a hostname after an underscore",
      "hostname",
      `zone_${dotted("customer-site", "io")}`,
    ],
    [
      "a hostname under a country code that is also a file ending",
      "hostname",
      dotted("customer-site", "md"),
    ],
    ["an e-mail address", "email", `owner@${dotted("mail", "bunny", "dev")}`],
    ["a hostname", "hostname", dotted("shop", "customer-site", "io")],
    [
      "a pull zone's system hostname",
      "hostname",
      dotted("zone", "b-cdn", "net"),
    ],
    ["a subdomain of an allowed name", "hostname", dotted("x", "bunny", "net")],
    [
      "a dotfile's name without its dot",
      "hostname",
      dotted("env", "production"),
    ],
    ["a UUID", "uuid", uuid],
    ["an upper-case UUID", "uuid", uuid.toUpperCase()],
    ["a public IPv4 address", "ipv4", dotted(8, 8, 4, 4)],
    ["a private IPv4 address", "ipv4", dotted(10, 0, 0, 7)],
    [
      "a full IPv6 address",
      "ipv6",
      ["2a01", "4f8", 0, 0, 0, 0, 0, 1].join(":"),
    ],
    ["a compressed IPv6 address", "ipv6", `fe80::${hex(4)}`],
  ];

  for (const [name, pattern, offender] of planted) {
    test(name, () => {
      expect(patternsIn(offender)).toContain(pattern);
      // Inside a record line, quoted, as it would sit in a JSON document.
      const line = `      "Value": "${offender}",`;
      expect(patternsIn(line)).toContain(pattern);
    });
  }

  test("an e-mail on a real domain is reported once, as an e-mail", () => {
    const found = scanText(`by pat@${dotted("corp", "io")} today`);
    expect(found.map((finding) => finding.pattern)).toEqual(["email"]);
  });

  test("a finding says where and how long, never what", () => {
    const secret = hex(48);
    const [finding] = scanText(`first line\n  key: ${secret}\n`);
    expect(finding).toEqual({
      pattern: "hex-run",
      line: 2,
      column: 8,
      length: 48,
    });
    const rendered = renderFinding({
      file: "__snapshots__/x.snap",
      ...finding!,
    });
    expect(rendered).toBe("__snapshots__/x.snap:2:8 hex-run (48 characters)");
    expect(rendered).not.toContain(secret);
  });
});

describe("the scan lets through what records legitimately hold", () => {
  const clean: Array<[string, string]> = [
    [
      "reserved second-level domains",
      "shop.example.com plain.example.org a.b.example.net",
    ],
    [
      "reserved top-level domains",
      "alpha-zone.b-cdn.test github.example x.invalid app.localhost",
    ],
    ["an e-mail on a reserved domain", "dana@example.com lee@mail.example.org"],
    ["the CLI's own hostnames", ALLOWED_HOSTNAMES.join(" ")],
    ["the configuration's key paths", ALLOWED_CONFIG_KEYS.join(" ")],
    [
      "file names",
      ".bunny/script.json dist/worker.js bunny.jsonc index.ts README.md",
    ],
    ["dotfiles", "config/.env.production `.env.local`"],
    ["numbers and versions", "12.345 0.5 07.891 bunny-cli/1.2.3"],
    ["dates and times", "2026-03-04T05:06:07.891 0001-01-01T00:00:00 12:00:00"],
    ["loopback addresses", `${dotted(127, 0, 0, 1)} ::1 [::1]:8080`],
    [
      "documentation addresses",
      `${dotted(192, 0, 2, 10)} ${dotted(198, 51, 100, 7)} ${dotted(203, 0, 113, 255)} 2001:db8::1`,
    ],
    ["a 23-character hexadecimal run", hex(23)],
    ["a 23-character base64 run", base64(23)],
    [
      "the longest property name of the API, 40 letters",
      "OptimizerStaticHtmlWordPressBypassCookie",
    ],
    [
      "short words mixing letters and digits in a long slug",
      "the-sha256-of-the-utf8-text-in-base64-form",
    ],
    [
      "an API error key",
      "pullzone.hostname_already_registered script.nothing_to_publish",
    ],
    ["documentation file names", "README.md AGENTS.md CHANGELOG.md"],
    [
      "a long path",
      "/compute/script/1001/variables/4001/and/a/longer/path/still",
    ],
    [
      "a long slug",
      "CANARY-deployment-key-do-not-print-and-not-a-real-key-either".toLowerCase(),
    ],
    [
      "the canaries",
      "CANARY-deployment-key-do-not-print CANARY-certificate-key-do-not-print",
    ],
    ["a fake release identifier", "release-uuid-3004"],
  ];

  for (const [name, text] of clean) {
    test(name, () => {
      expect(scanText(text)).toEqual([]);
    });
  }
});

describe("configuration key paths", () => {
  test("are exact: a dotted token that only starts like one is still a hostname", () => {
    for (const text of [
      dotted("scripts", "other"),
      dotted("scripts", "id", "io"),
      dotted("scripts", "main", "example-cdn", "net"),
      dotted("my", "scripts", "id"),
    ]) {
      expect([text, patternsIn(text)]).toEqual([text, ["hostname"]]);
    }
  });
});

describe("values of the fake account let through by value", () => {
  /** A storage path as a snapshot's storage section prints one: long enough that its first name is judged as a word of a run. */
  const storagePath = (zone: string) => `PUT /${zone}/css/site.css (22 bytes)`;
  /** Eight characters, letters and digits mixed, as a digest gives them. */
  const digest = (seed: string) =>
    createHash("sha256").update(seed).digest("hex").slice(0, 8);

  test("the derived zone names are the ones the fake's account id gives, for the scripts the scenarios deploy", () => {
    const account = digest(seedState().accountId);
    expect([...DERIVED_ZONE_NAMES].sort()).toEqual(
      ["alpha-standalone", "gamma-bare", "my-script"].map(
        (script) => `sz-${account}-${script}`,
      ),
    );
  });

  test("a storage path under one of them passes, as the name does alone", () => {
    for (const name of DERIVED_ZONE_NAMES) {
      expect([name, scanText(name)]).toEqual([name, []]);
      expect([name, scanText(storagePath(name))]).toEqual([name, []]);
      expect(scanText(`GET /${name}/img/icons/ -> 200`)).toEqual([]);
    }
  });

  test("control: the same path under a name of the same shape that is not in the list is still flagged", () => {
    const [listed = ""] = DERIVED_ZONE_NAMES;
    const account = listed.slice("sz-".length, "sz-".length + 8);
    for (const name of [
      // Another account's digest, the same script.
      `sz-${digest("another account")}-alpha-standalone`,
      // The fake's account, a script no scenario deploys.
      `sz-${account}-beta-middleware`,
      // A listed name with more after it, or before it, in the same word.
      `${listed}-2`,
      `x-${listed}`,
    ]) {
      expect(DERIVED_ZONE_NAMES).not.toContain(name);
      expect([name, patternsIn(storagePath(name))]).toEqual([
        name,
        ["long-token"],
      ]);
    }
  });

  test("control: a listed name does not excuse a key beside it in the same run", () => {
    const [listed = ""] = DERIVED_ZONE_NAMES;
    expect(patternsIn(`/${listed}/${base36(24)}`)).toEqual(["long-token"]);
  });

  test("the seeded rule Guids pass; any other UUID, a seeded one with one character changed among them, is still flagged", () => {
    for (const guid of SEEDED_RULE_GUIDS) {
      expect([guid, scanText(`{"Guid":"${guid}"}`)]).toEqual([guid, []]);
      for (const other of [
        guid.replace(/.$/, "f"),
        guid.replace(/.$/, "F"),
        guid.replace(/^0/, "1"),
      ]) {
        expect(SEEDED_RULE_GUIDS).not.toContain(other);
        expect(patternsIn(`{"Guid":"${other}"}`)).toContain("uuid");
      }
    }
    expect(patternsIn(uuid)).toContain("uuid");
  });
});

describe("reserved domains", () => {
  test("are the RFC 2606 and RFC 6761 names and nothing that only resembles them", () => {
    for (const name of [
      "example.com",
      "a.example.com",
      "EXAMPLE.ORG",
      "example.net",
      "anything.test",
      "x.example",
      "y.invalid",
      "z.localhost",
      "localhost",
    ]) {
      expect([name, isReservedDomain(name)]).toEqual([name, true]);
    }
    for (const name of [
      dotted("notexample", "com"),
      dotted("example", "com", "evil", "io"),
      dotted("example", "co"),
      dotted("contest", "io"),
      dotted("bunny", "net"),
    ]) {
      expect([name, isReservedDomain(name)]).toEqual([name, false]);
    }
  });
});

describe("the committed files", () => {
  test("fixtures and snapshots hold no offender", async () => {
    const findings = await scanFiles();
    // Rendered so a failure names the file and the place, and no value.
    expect(findings.map(renderFinding)).toEqual([]);
  });

  test("the scan reads the snapshots, not an empty directory", () => {
    // A positive control: if the snapshots moved, the test above would pass on nothing.
    const snapshots = scannedFiles().filter((file) =>
      file.includes("/snapshots/__snapshots__/"),
    );
    expect(snapshots.length).toBeGreaterThan(0);
  });

  test("the scan reads the fixtures: each committed one, and its findings", () => {
    // The same control for `fixtures/`: a moved directory would be scanned as nothing.
    const scanned = scannedFiles()
      .filter((file) => file.includes("/conformance/fixtures/"))
      .map((file) => file.slice(file.lastIndexOf("/") + 1))
      .sort();
    expect(scanned).toEqual([
      "creation.findings.txt",
      "creation.json",
      "pullzone.findings.txt",
      "pullzone.json",
      "script.findings.txt",
      "script.json",
    ]);
  });
});

/**
 * How the generator names commands and flags, reads enum descriptions, and
 * gates unnamed commands. `pnpm generate` applies these to every spec; the
 * cases are names from today's specs.
 */
import { describe, expect, test } from "vitest";
import { commandPath, enumDescription, flagName, namingProblems, negationOf } from "./naming.ts";

describe("flagName", () => {
  test.each([
    ["perPage", "per-page"],
    ["db_id", "db-id"],
    ["Domain", "domain"],
    ["AWSSigningEnabled", "aws-signing-enabled"],
    ["ConnectionLimitPerIPCount", "connection-limit-per-ip-count"],
    ["LoggingIPAnonymizationEnabled", "logging-ip-anonymization-enabled"],
    ["EnableGeoZoneASIA", "enable-geo-zone-asia"],
    ["UILanguage", "ui-language"],
    ["ForceSSL", "force-ssl"],
    ["EnableTLS1", "enable-tls1"],
    ["EnableTLS1_1", "enable-tls1-1"],
    ["EnableMP4Fallback", "enable-mp4-fallback"],
    ["deleteMp4Files", "delete-mp4-files"],
    ["OriginRetry5XXResponses", "origin-retry-5xx-responses"],
    ["Rewrite404To200", "rewrite-404-to-200"],
    ["Bitrate1080p", "bitrate-1080p"],
    ["Nameserver1", "nameserver1"],
    ["useOnlyHttp01", "use-only-http-01"],
    ["OptimizerEnableWebP", "optimizer-enable-webp"],
    ["OptimizerMinifyJavaScript", "optimizer-minify-javascript"],
    ["MaxWebSocketConnections", "max-websocket-connections"],
    ["EnableWebSockets", "enable-websockets"],
    ["ShieldDDosProtectionEnabled", "shield-ddos-protection-enabled"],
    ["IPv6Only", "ipv6-only"],
  ])("%s → --%s", (name, flag) => {
    expect(flagName(name)).toBe(flag);
  });
});

describe("negationOf", () => {
  test("a negative boolean is turned off by its opposite", () => {
    expect(negationOf("disable-cookies")).toBe("enable-cookies");
    expect(negationOf("disabled")).toBe("enabled");
    expect(negationOf("block-post-requests")).toBe("allow-post-requests");
  });

  test("everything else keeps --no-", () => {
    expect(negationOf("enable-logging")).toBeUndefined();
    expect(negationOf("ignore-query-strings")).toBeUndefined();
    expect(negationOf("disabler")).toBeUndefined();
  });

  test("an opposite that is already a flag of the command keeps --no-", () => {
    expect(negationOf("disable-cookies", new Set(["enable-cookies"]))).toBeUndefined();
  });
});

describe("enumDescription", () => {
  test("the value table goes, the prose stays", () => {
    expect(
      enumDescription(
        "The execution phase of the edge script\n\n0 = Cache\n1 = Load Balancer\n2 = Pre-Cache",
        [0, 1, 2],
      ),
    ).toBe("The execution phase of the edge script");
  });

  test("a listing inside a sentence loses its numbers", () => {
    expect(enumDescription("Address-family policy: 0=IPv4Only, 1=DualStack (default), 2=IPv6Only.", [0, 1, 2])).toBe(
      "Address-family policy: IPv4Only, DualStack (default), IPv6Only.",
    );
  });

  test("a single number in prose is not a listing", () => {
    expect(enumDescription("Set to 1 = on for legacy clients", [0, 1])).toBe("Set to 1 = on for legacy clients");
  });

  test("nothing but the table: no description", () => {
    expect(enumDescription("0 = Full\n1 = Lite", [0, 1])).toBeUndefined();
    expect(enumDescription("<details><summary>Values</summary>0 = Full</details>", [0])).toBeUndefined();
  });
});

describe("commandPath", () => {
  test("the overlay's words win", () => {
    expect(
      commandPath({ operationId: "DnsZonePublic_AddRecord", summary: "Add DNS Record" }, "dns", "dns records add"),
    ).toEqual({
      path: ["dns", "records", "add"],
      named: true,
    });
  });

  test("without them, the summary names it, and says so", () => {
    expect(
      commandPath(
        { operationId: "ManageDnsZoneDnsSecEndpoint_DisableDnsSecDnsZone", summary: "Disable DNSSEC on a DNS Zone" },
        "dns",
        undefined,
      ),
    ).toEqual({ path: ["dns", "disable-dnssec-on-a-dns-zone"], named: false });
  });
});

describe("the naming gate", () => {
  const derived = [
    { operationId: "Thing_Scan", tag: "DNS Zone", path: ["dns", "trigger-a-scan"], owner: "dns.ts" },
  ] as const;

  test("an operation named only by its summary fails, naming the file to edit", () => {
    const [problem, ...rest] = namingProblems(derived, new Map(), new Set());
    expect(rest).toEqual([]);
    expect(problem).toContain("Thing_Scan");
    expect(problem).toContain('"bunny dns trigger-a-scan"');
    expect(problem).toContain("generator/overlay/dns.ts");
    expect(problem).toContain("unnamed");
  });

  test("a tag no overlay owns asks for a groups entry too", () => {
    const [problem] = namingProblems([{ ...derived[0], owner: undefined }], new Map(), new Set());
    expect(problem).toContain('add a groups entry for "DNS Zone"');
  });

  test("an allowlisted operation passes", () => {
    expect(namingProblems(derived, new Map([["Thing_Scan", "dns.ts"]]), new Set())).toEqual([]);
  });

  test("an allowlist entry in another team's file fails", () => {
    expect(namingProblems(derived, new Map([["Thing_Scan", "cdn.ts"]]), new Set())).toEqual([
      'cdn.ts lists Thing_Scan in unnamed, but its tag "DNS Zone" belongs to dns.ts: move it there',
    ]);
  });

  test("an allowlist entry that has since been named is stale", () => {
    expect(namingProblems([], new Map([["Thing_Scan", "dns.ts"]]), new Set(["Thing_Scan"]))).toEqual([
      "dns.ts lists Thing_Scan in unnamed, but it is named in commands: remove it from unnamed",
    ]);
  });
});

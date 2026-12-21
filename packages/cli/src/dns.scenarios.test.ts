/**
 * `bunny dns zones export|import` and `dns records preset`, end to end
 * against the fake API: a zone file printed or written, one sent as text,
 * and a preset's plan.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type RunOptions, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };
const ZONEFILE = "$ORIGIN example.com.\n@ 300 IN A 203.0.113.10\n";

const routes = {
  "dns.zones.get": {
    body: { Id: 9, Domain: "example.com", Records: [{ Id: 1, Type: 3, Name: "", Value: "v=spf1 -all" }] },
  },
  "dns.zones.export": { body: ZONEFILE },
} satisfies RunOptions["routes"];

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-dns-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

describe("dns zones export", () => {
  test("prints the zone file, or writes it with --out", async () => {
    const printed = await runCli(["dns", "zones", "export", "9"], { routes, env: KEY });
    expect(printed.exit, printed.stdout + printed.stderr).toBe(0);
    expect(JSON.parse(printed.stdout)).toEqual({ zone: 9, domain: "example.com", zonefile: ZONEFILE, files: [] });

    const written = await runCli(["dns", "zones", "export", "9", "--out", "example.com.zone"], { routes, env: KEY });
    expect(written.exit, written.stdout + written.stderr).toBe(0);
    expect(JSON.parse(written.stdout)).toEqual({
      zone: 9,
      domain: "example.com",
      files: [{ path: "example.com.zone", size: ZONEFILE.length }],
    });
    expect(await readFile(join(cwd, "example.com.zone"), "utf8")).toBe(ZONEFILE);
  });
});

describe("dns zones import", () => {
  test("sends the zone file as its text, which the spec leaves out", async () => {
    await writeFile(join(cwd, "example.com.zone"), ZONEFILE);
    const result = await runCli(["dns", "zones", "import", "9", "--file", "example.com.zone"], {
      routes: { "dns.zones.import": { body: { RecordsSuccessful: 1, RecordsFailed: 0, RecordsSkipped: 0 } } },
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ RecordsSuccessful: 1, RecordsFailed: 0, RecordsSkipped: 0 });
    expect(result.requests).toEqual([
      { command: "dns.zones.import", method: "POST", path: "/dnszone/9/import", body: ZONEFILE },
    ]);
  });
});

describe("dns records preset", () => {
  test("a dry run reads the zone, and plans only the records it hasn't got", async () => {
    const result = await runCli(["dns", "records", "preset", "no-email", "--zone", "9", "--dry-run"], {
      routes,
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    // The SPF record is there already: only the null MX and the DMARC policy are planned.
    expect(JSON.parse(result.stdout).writes.map((write: { body: unknown }) => write.body)).toEqual([
      { Type: 4, Name: "", Value: ".", Priority: 0 },
      { Type: 3, Name: "_dmarc", Value: "v=DMARC1; p=reject" },
    ]);
    expect(result.requests.map(({ method, command }) => `${method} ${command}`)).toEqual(["GET dns.zones.get"]);
  });
});

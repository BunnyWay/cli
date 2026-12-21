/**
 * `bunny migrate`, end to end: the released CLI's bunny.jsonc and `.bunny/`
 * links in a temporary directory, moved to this CLI's file.
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MemoryConnection } from "@bunny.net/domain";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runCli } from "./testing/harness.ts";

let previous: string;
let cwd: string;

beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-migrate-"));
  process.chdir(cwd);
  await mkdir(join(cwd, ".bunny"));
  await writeFile(
    join(cwd, "bunny.jsonc"),
    JSON.stringify({ version: "2026-05-11", sites: { name: "docs", dir: "dist", spa: true } }),
  );
  await writeFile(join(cwd, ".bunny/site.json"), JSON.stringify({ id: 99, name: "docs" }));
});
afterEach(() => {
  process.chdir(previous);
});

describe("bunny migrate", () => {
  test("any other command says the file is the released CLI's, and how to move it", async () => {
    const result = await runCli(["deploy"], {});
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("Run `bunny migrate`");
  });

  test("--dry-run says what it would write and remove, and changes nothing", async () => {
    const result = await runCli(["migrate", "--dry-run"], {});
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      replaced: true,
      entries: [{ section: "sites", key: "docs", id: 99 }],
      removes: [".bunny/site.json"],
      dryRun: true,
    });
    expect(await readFile(join(cwd, "bunny.jsonc"), "utf8")).toContain("2026-05-11");
    expect(await readdir(join(cwd, ".bunny"))).toEqual(["site.json"]);
  });

  test("without a terminal it needs --force, and with it writes the file and removes the links", async () => {
    expect((await runCli(["migrate"], {})).exit).not.toBe(0);
    expect(await readFile(join(cwd, "bunny.jsonc"), "utf8")).toContain("2026-05-11");

    const result = await runCli(["migrate", "--force"], {});
    expect(result.exit, result.stdout).toBe(0);
    const written = JSON.parse(await readFile(join(cwd, "bunny.jsonc"), "utf8"));
    expect(written.sites).toEqual({ docs: { id: 99, name: "docs", dir: "dist", spa: true } });
    // The .bunny/ it emptied goes too.
    await expect(readdir(join(cwd, ".bunny"))).rejects.toThrow();
    // Once moved, there's nothing left to do.
    expect(JSON.parse((await runCli(["migrate", "--dry-run"], {})).stdout).error).toContain("Nothing to migrate");
  });

  describe("import credentials the released CLI saved", () => {
    const FILE = "config/bunnynet/stream-import-credentials.json";
    const CREDENTIALS = JSON.stringify({
      default: {
        vimeo: { VIMEO_ACCESS_TOKEN: "old-vimeo-token" },
        mux: { MUX_TOKEN_ID: "old-mux-id" },
        wistia: { WISTIA_ACCESS_TOKEN: "old-wistia-token" },
      },
      work: { vimeo: { VIMEO_ACCESS_TOKEN: "old-work-token" } },
    });
    /** No key in it: saving a connection needs none. */
    const env = () => ({ XDG_CONFIG_HOME: join(cwd, "config") });
    const wistia = () =>
      new Map<string, MemoryConnection>([
        ["wistia:default", { values: { wistiaToken: "newer" }, savedAt: "2026-12-01T00:00:00.000Z" }],
      ]);
    beforeEach(async () => {
      await mkdir(join(cwd, "config/bunnynet"), { recursive: true });
      await writeFile(join(cwd, FILE), CREDENTIALS);
    });

    test("are saved as connections, in a project or not: none replaced, no value printed, the old file kept", async () => {
      const vault = wistia();
      const result = await runCli(["migrate", "--force"], { env: env(), machine: { vault } });
      expect(result.exit, result.stdout).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ connections: ["vimeo:default"], entries: [{ key: "docs" }] });
      expect(vault.get("vimeo:default")?.values).toEqual({ vimeoToken: "old-vimeo-token" });
      expect(vault.get("wistia:default")?.values).toEqual({ wistiaToken: "newer" });
      expect(vault.size).toBe(2);
      expect(await readFile(join(cwd, FILE), "utf8")).toBe(CREDENTIALS);

      // The project is moved now, so only another profile's credentials are left.
      const work = new Map<string, MemoryConnection>();
      const other = await runCli(["migrate", "--profile", "work", "--force"], { env: env(), machine: { vault: work } });
      expect(JSON.parse(other.stdout).connections).toEqual(["vimeo:default"]);
      expect(work.get("vimeo:default")?.values).toEqual({ vimeoToken: "old-work-token" });
      expect(`${result.stdout}${result.stderr}${other.stdout}${other.stderr}`).not.toMatch(/old-|newer/);
    });

    test("--dry-run, or nobody to ask, saves nothing; what can't be saved is said", async () => {
      const vault = wistia();
      const plan = await runCli(["migrate", "--dry-run"], { env: env(), machine: { vault } });
      const { connections, notes } = JSON.parse(plan.stdout);
      expect(connections).toEqual(["vimeo:default"]);
      expect(notes.join("\n")).toMatch(
        /mux credentials aren't complete[\s\S]*wistia:default is saved already[\s\S]*Profile work/,
      );
      expect((await runCli(["migrate"], { env: env(), machine: { vault } })).exit).toBe(1);
      expect(vault.size).toBe(1);
    });
  });
});

/**
 * `bunny migrate`, end to end: the released CLI's bunny.jsonc and `.bunny/`
 * links in a temporary directory, moved to this CLI's file.
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
});

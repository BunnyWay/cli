/**
 * `bunny storage files`, end to end against the fake API and a fake Edge
 * Storage: the zone is read with the account key, its files reached with
 * its password at its storage host; uploads read local files, downloads
 * write them through the safe writer.
 */
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };
const ZONE = "assets";
const storageZone = {
  Id: 5,
  Name: ZONE,
  Region: "DE",
  ZoneTier: 0,
  Password: "zone-pass",
  StorageHostname: "storage.bunnycdn.com",
  PullZones: [],
};
const routes = { "storage.zones.get": { body: storageZone } };
const text = (value: string) => new TextEncoder().encode(value);
const stored = () =>
  new Map([
    [`${ZONE}/index.html`, text("<h1>hi</h1>")],
    [`${ZONE}/img/logo.svg`, text("<svg/>")],
    [`${ZONE}/img/icons/a.svg`, text("<svg a/>")],
  ]);

const commands = (result: { readonly requests: ReadonlyArray<{ readonly command: string }> }) =>
  result.requests.map(({ command }) => command);

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-files-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

describe("storage files list", () => {
  test("reads the zone with the account key, then lists the root at its storage host", async () => {
    const result = await runCli(["storage", "files", "list", "--zone", "5", "--output", "json"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual(["storage.zones.get", "storage.files.list"]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      zone: { id: 5, name: ZONE },
      folder: "",
      files: [
        { path: "img/", directory: true, size: 0 },
        { path: "index.html", directory: false, size: 11 },
      ],
    });
  });

  test("--zone takes the zone's name: looked up, then its files listed", async () => {
    const result = await runCli(["storage", "files", "list", "--zone", ZONE, "--output", "json"], {
      routes: { ...routes, "storage.zones.list": { body: [storageZone] } },
      storage: stored(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual(["storage.zones.list", "storage.zones.get", "storage.files.list"]);
  });

  test("--recursive walks every folder under the one named", async () => {
    const result = await runCli(["storage", "files", "list", "img", "--recursive", "--zone", "5", "--output", "json"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).files.map((file: { path: string }) => file.path)).toEqual([
      "img/icons/",
      "img/icons/a.svg",
      "img/logo.svg",
    ]);
  });

  test("a path with .. in it is refused before anything is sent to the storage host", async () => {
    const result = await runCli(["storage", "files", "list", "img/../..", "--zone", "5"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(JSON.parse(result.stdout).error).toMatch(/\.\./);
    expect(commands(result)).not.toContain("storage.files.list");
  });
});

describe("storage files upload", () => {
  test("a file goes to its own name, with its checksum (the fake refuses a wrong one)", async () => {
    await writeFile(join(cwd, "robots.txt"), "User-agent: *");
    const storage = stored();
    const result = await runCli(["storage", "files", "upload", "robots.txt", "--zone", "5", "--output", "json"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(new TextDecoder().decode(storage.get(`${ZONE}/robots.txt`))).toBe("User-agent: *");
    expect(JSON.parse(result.stdout).files).toEqual([{ path: "robots.txt", size: 13, sha256: expect.any(String) }]);
  });

  test("--to a folder puts the file in it; --to a path renames it", async () => {
    await writeFile(join(cwd, "a.txt"), "a");
    const storage = new Map<string, Uint8Array>();
    for (const to of ["docs/", "docs/b.txt"]) {
      const result = await runCli(["storage", "files", "upload", "a.txt", "--to", to, "--zone", "5"], {
        routes,
        storage,
        env: KEY,
      });
      expect(result.exit, result.stdout).toBe(0);
    }
    expect([...storage.keys()].sort()).toEqual([`${ZONE}/docs/a.txt`, `${ZONE}/docs/b.txt`]);
  });

  test("--dir uploads every file under the folder, keeping their places, and skips node_modules", async () => {
    await mkdir(join(cwd, "dist/css"), { recursive: true });
    await mkdir(join(cwd, "dist/node_modules/x"), { recursive: true });
    await writeFile(join(cwd, "dist/index.html"), "<p/>");
    await writeFile(join(cwd, "dist/css/site.css"), "p{}");
    await writeFile(join(cwd, "dist/node_modules/x/i.js"), "x");
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["storage", "files", "upload", "--dir", "dist", "--to", "v2", "--zone", "5"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect([...storage.keys()].sort()).toEqual([`${ZONE}/v2/css/site.css`, `${ZONE}/v2/index.html`]);
  });

  test("--dry-run says what it would upload and sends nothing to the storage host", async () => {
    await writeFile(join(cwd, "a.txt"), "abc");
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["storage", "files", "upload", "a.txt", "--zone", "5", "--dry-run"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(storage.size).toBe(0);
    expect(commands(result)).toEqual(["storage.zones.get"]);
    expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true, writes: [], files: [`would write ${ZONE}/a.txt`] });
  });

  test("a large file is streamed to the storage host with its length, never read whole", async () => {
    // Over the 4 MB above which an upload streams; the last byte shows the end arrived.
    const size = 4 * 1024 * 1024 + 3;
    const bytes = new Uint8Array(size).fill(1);
    bytes[size - 1] = 9;
    await writeFile(join(cwd, "clip.mp4"), bytes);
    const storage = stored();
    const log = machineLog();
    const result = await runCli(["storage", "files", "upload", "clip.mp4", "--zone", "5", "--output", "json"], {
      routes,
      storage,
      env: KEY,
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    const put = result.requests.find((request) => request.command === "storage.files.put");
    expect(put?.streamed).toEqual({ contentLength: size, received: size });
    expect(storage.get(`${ZONE}/clip.mp4`)?.at(-1)).toBe(9);
    // Hashed as it's read (the fake checks the checksum), then streamed: never a whole-file read.
    expect(log.reads.map((read) => read.how)).toEqual(["hash", "stream"]);
  });

  test("--dir lists the folder and reads each file only when its turn to upload comes", async () => {
    await mkdir(join(cwd, "many"), { recursive: true });
    for (let index = 0; index < 20; index++) await writeFile(join(cwd, `many/f${index}.txt`), `${index}`);
    const log = machineLog();
    const result = await runCli(["storage", "files", "upload", "--dir", "many", "--zone", "5"], {
      routes,
      storage: new Map(),
      env: KEY,
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    // Each file read twice (its hash, then its body), never more than the upload's 8 at a time ahead of the puts.
    expect(log.reads).toHaveLength(40);
    expect(new Set(log.reads.map((read) => read.path)).size).toBe(20);
  });

  test("--dry-run of a folder reads none of its files", async () => {
    await mkdir(join(cwd, "dist"), { recursive: true });
    await writeFile(join(cwd, "dist/index.html"), "<p/>");
    const log = machineLog();
    const result = await runCli(["storage", "files", "upload", "--dir", "dist", "--zone", "5", "--dry-run"], {
      routes,
      storage: new Map(),
      env: KEY,
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(log.reads).toEqual([]);
  });

  test("a file and --dir together are refused", async () => {
    await writeFile(join(cwd, "a.txt"), "a");
    await mkdir(join(cwd, "d"));
    const result = await runCli(["storage", "files", "upload", "a.txt", "--dir", "d", "--zone", "5"], {
      routes,
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(JSON.parse(result.stdout).error).toMatch(/not both/);
  });
});

describe("storage files download", () => {
  test("a file is written to its own name here; the printed document has no bytes", async () => {
    const result = await runCli(["storage", "files", "download", "img/logo.svg", "--zone", "5", "--output", "json"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(await readFile(join(cwd, "logo.svg"), "utf8")).toBe("<svg/>");
    expect(JSON.parse(result.stdout).files).toEqual([{ path: "logo.svg", remote: "img/logo.svg", size: 6 }]);
  });

  test("a folder recurses into --out, making the folders it needs", async () => {
    const result = await runCli(["storage", "files", "download", "img/", "--out", "out/images", "--zone", "5"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(await readFile(join(cwd, "out/images/logo.svg"), "utf8")).toBe("<svg/>");
    expect(await readFile(join(cwd, "out/images/icons/a.svg"), "utf8")).toBe("<svg a/>");
  });

  test("a missing file is not found, and nothing is written", async () => {
    const result = await runCli(["storage", "files", "download", "nope.txt", "--zone", "5"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(JSON.parse(result.stdout).error).toMatch(/nope\.txt not found/);
    await expect(readFile(join(cwd, "nope.txt"))).rejects.toThrow();
  });

  test("never writes through a symbolic link leading out of the folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "bunny-outside-"));
    await writeFile(join(outside, "target"), "keep");
    await symlink(join(outside, "target"), join(cwd, "logo.svg"));
    const result = await runCli(["storage", "files", "download", "img/logo.svg", "--zone", "5"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(JSON.parse(result.stdout).error).toMatch(/symbolic link/);
    expect(await readFile(join(outside, "target"), "utf8")).toBe("keep");
  });
});

describe("storage files remove", () => {
  test("needs --force without a terminal", async () => {
    const storage = stored();
    const result = await runCli(["storage", "files", "remove", "index.html", "--zone", "5"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(storage.has(`${ZONE}/index.html`)).toBe(true);
  });

  test("a folder ending in / goes with everything under it", async () => {
    const storage = stored();
    const result = await runCli(["storage", "files", "remove", "img/", "--zone", "5", "--force", "--output", "json"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect([...storage.keys()]).toEqual([`${ZONE}/index.html`]);
    expect(JSON.parse(result.stdout)).toMatchObject({ deleted: "img/", directory: true });
  });

  test("--dry-run says what it would delete, and deletes nothing", async () => {
    const storage = stored();
    const result = await runCli(["storage", "files", "remove", "img/", "--zone", "5", "--dry-run"], {
      routes,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(storage.size).toBe(3);
    expect(JSON.parse(result.stdout).files).toEqual([`would delete ${ZONE}/img/ and everything under it`]);
  });

  test("the zone's root is refused: that's deleting the zone", async () => {
    const result = await runCli(["storage", "files", "remove", "/", "--zone", "5", "--force"], {
      routes,
      storage: stored(),
      env: KEY,
    });
    expect(result.exit).not.toBe(0);
    expect(JSON.parse(result.stdout).error).toMatch(/whole zone/);
    expect(commands(result)).toEqual([]);
  });
});

/**
 * A storage zone's files, over the in-memory `Api` and `Files` adapters:
 * no HTTP, no CLI. The zone is read for its name, host and password;
 * every file call goes to that address.
 */
import {
  apiInMemory,
  type FilesCall,
  filesInMemory,
  filesPlanning,
  makeFilesPlan,
  type storageRejected,
} from "@bunny.net/catalogue";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { StorageZoneId } from "../kernel/ids.ts";
import { localFileInMemory, makeLocalPlan, Planning, type RangeRead, STREAM_OVER } from "../kernel/ports/index.ts";
import {
  downloadFiles,
  downloadTarget,
  listFiles,
  remotePath,
  removeFiles,
  uploadFiles,
  uploadTargets,
} from "./index.ts";

const ID = Schema.decodeSync(StorageZoneId)(5);
const zone = {
  Id: 5,
  Name: "assets",
  Region: "DE",
  ZoneTier: 0,
  Password: "zone-pass",
  StorageHostname: "ny.storage.bunnycdn.com",
  ReplicationRegions: [],
  PullZones: [],
};
const text = (value: string) => new TextEncoder().encode(value);

/** This machine's files, for `LocalFile`, and every read and put in the order they happened. */
const disk = new Map([
  ["local/a.txt", text("abc")],
  ["clip.mp4", new Uint8Array(STREAM_OVER + 1).fill(7)],
]);

const setup = (fail?: (call: FilesCall) => ReturnType<typeof storageRejected> | undefined) => {
  // Reads and puts share one log, so a test sees which came first.
  const order: Array<RangeRead | FilesCall> = [];
  const calls = order as Array<FilesCall>;
  const store = new Map([
    ["assets/index.html", text("<h1>hi</h1>")],
    ["assets/img/logo.svg", text("<svg/>")],
    ["assets/img/icons/a.svg", text("<svg a/>")],
  ]);
  const layer = Layer.mergeAll(
    apiInMemory({ "storage.zones.get": { value: zone } }),
    filesInMemory(store, calls, fail),
    localFileInMemory(disk, order as Array<RangeRead>),
  );
  return { calls, store, layer, order };
};

describe("paths", () => {
  test("a path in a zone never has . or .. in it; leading slashes go", () => {
    expect(remotePath("/a//b/")).toEqual({ path: "a/b/" });
    expect(remotePath("a/../b")).toHaveProperty("problem");
    expect(remotePath("./a")).toHaveProperty("problem");
  });

  test("an upload goes to its own name, into a folder, or to the path given", () => {
    const one = [{ path: "a.txt" }];
    expect(uploadTargets(one, false, undefined)).toEqual(["a.txt"]);
    expect(uploadTargets(one, false, "docs/")).toEqual(["docs/a.txt"]);
    expect(uploadTargets(one, false, "/docs/b.txt")).toEqual(["docs/b.txt"]);
    expect(uploadTargets([{ path: "x/y.css" }], true, "v2")).toEqual(["v2/x/y.css"]);
  });

  test("a download goes to its own name here, or keeps its place under the folder's name", () => {
    expect(downloadTarget("img/logo.svg", "img/logo.svg", undefined, "assets")).toBe("logo.svg");
    expect(downloadTarget("img/icons/a.svg", "img/", undefined, "assets")).toBe("img/icons/a.svg");
    expect(downloadTarget("img/icons/a.svg", "img/", "out/", "assets")).toBe("out/icons/a.svg");
    expect(downloadTarget("index.html", "", undefined, "assets")).toBe("assets/index.html");
  });
});

describe("files in a zone", () => {
  test("list reaches the zone's own host with its password", async () => {
    const { calls, layer } = setup();
    const listed = await Effect.runPromise(listFiles(ID, { recursive: true }).pipe(Effect.provide(layer)));
    expect(listed.files.map((file) => file.path)).toEqual([
      "img/",
      "img/icons/",
      "img/icons/a.svg",
      "img/logo.svg",
      "index.html",
    ]);
    expect(calls.map((call) => call.key)).toEqual(["assets/", "assets/img/", "assets/img/icons/"]);
  });

  test("upload sends each file with its SHA-256 to where it goes", async () => {
    const { store, layer } = setup();
    const uploaded = await Effect.runPromise(
      uploadFiles(ID, { dir: { path: "local", files: [{ path: "a.txt", size: 3 }] }, to: "new" }).pipe(
        Effect.provide(layer),
      ),
    );
    expect(uploaded.files).toEqual([
      { path: "new/a.txt", size: 3, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    ]);
    expect(new TextDecoder().decode(store.get("assets/new/a.txt"))).toBe("abc");
  });

  test("a folder's files are read when their turn comes, never all before the first is sent", async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ path: `f${index}.txt`, size: 1 }));
    for (const file of many) disk.set(`many/${file.path}`, text("x"));
    const { layer, order } = setup();
    await Effect.runPromise(uploadFiles(ID, { dir: { path: "many", files: many } }).pipe(Effect.provide(layer)));
    const firstPut = order.findIndex((event) => "method" in event && event.method === "put");
    const lastRead = order.findLastIndex((event) => "offset" in event);
    expect(firstPut).toBeLessThan(lastRead);
    // At any moment, at most the upload's concurrency (8) files have been read and not yet sent.
    let open = 0;
    let most = 0;
    const read = new Set<string>();
    for (const event of order) {
      if ("offset" in event && !read.has(event.path)) {
        read.add(event.path);
        most = Math.max(most, ++open);
      } else if ("method" in event && event.method === "put") open--;
    }
    expect(most).toBeLessThanOrEqual(8);
  });

  test("a large file is streamed to the zone, hashed as it's read, never read whole", async () => {
    const { store, layer, order } = setup();
    const uploaded = await Effect.runPromise(
      uploadFiles(ID, { file: { path: "clip.mp4", name: "clip.mp4", size: STREAM_OVER + 1 } }).pipe(
        Effect.provide(layer),
      ),
    );
    expect(order.filter((event) => "offset" in event).map((event) => (event as RangeRead).how)).toEqual([
      "hash",
      "stream",
    ]);
    expect(order.find((event) => "method" in event && event.method === "put")).toMatchObject({ streamed: true });
    expect(store.get("assets/clip.mp4")?.length).toBe(STREAM_OVER + 1);
    expect(uploaded.files[0]).toMatchObject({ path: "clip.mp4", size: STREAM_OVER + 1, sha256: expect.any(String) });
  });

  test("a dry run reads nothing, and says what it would send", async () => {
    const { layer, order } = setup();
    const plan = makeLocalPlan();
    const filesPlan = makeFilesPlan();
    const uploaded = await Effect.runPromise(
      uploadFiles(ID, { dir: { path: "local", files: [{ path: "a.txt", size: 3 }] } }).pipe(
        Effect.provide(filesPlanning(filesPlan)),
        Effect.provide(layer),
        Effect.provideService(Planning, plan),
      ),
    );
    expect(order).toEqual([]);
    expect(filesPlan.puts).toEqual([{ zone: "assets", path: "a.txt", bytes: 3 }]);
    expect(uploaded.files).toEqual([{ path: "a.txt", size: 3 }]);
  });

  test("download of a folder fetches every file under it", async () => {
    const { layer } = setup();
    const downloaded = await Effect.runPromise(downloadFiles(ID, { path: "img/" }).pipe(Effect.provide(layer)));
    expect(downloaded.files.map((file) => [file.remote, file.path])).toEqual([
      ["img/icons/a.svg", "img/icons/a.svg"],
      ["img/logo.svg", "img/logo.svg"],
    ]);
  });

  test("download of a missing file, or an empty folder, is ObjectNotFound", async () => {
    const { layer } = setup();
    for (const path of ["nope.txt", "empty/"]) {
      const exit = await Effect.runPromiseExit(downloadFiles(ID, { path }).pipe(Effect.provide(layer)));
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("ObjectNotFound");
    }
  });

  test("delete of a folder takes everything under it; the root is refused", async () => {
    const { store, layer } = setup();
    await Effect.runPromise(removeFiles(ID, { path: "img/" }).pipe(Effect.provide(layer)));
    expect([...store.keys()]).toEqual(["assets/index.html"]);
    const root = await Effect.runPromiseExit(removeFiles(ID, { path: "//" }).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(root)).toBe(true);
    expect(store.size).toBe(1);
  });
});

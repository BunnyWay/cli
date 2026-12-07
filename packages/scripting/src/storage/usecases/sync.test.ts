import { describe, expect, test } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import {
  Cause,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
} from "effect";
import {
  createFakeStorage,
  type FakeStorageZone,
  sha256Of,
} from "../../testing/fake-api/storage.ts";
import {
  MemoryAssetTree,
  memoryLocalAssets,
} from "../../testing/memory/local-assets.ts";
import {
  type MemoryStoredAssetsOptions,
  memoryStoredAssets,
} from "../../testing/memory/stored-assets.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import { type AssetPath, assetPathFrom } from "../domain/asset-path.ts";
import {
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import {
  AssetLinkRefused,
  AssetsUnreadable,
  assetsDirectoryFrom,
} from "../domain/local-failures.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";
import {
  carryOutSync,
  SYNC_CONCURRENCY,
  type SyncOutcome,
  SyncStopped,
} from "./carry-out-sync.ts";
import { PlannedSync, planAssets } from "./plan-assets.ts";

/**
 * The two use cases, on the in-memory ports: a file tree held in memory,
 * and the fake storage host's store with nothing listening.
 */

const ZONE = "assets";
const DIRECTORY = assetsDirectoryFrom("/work/assets");

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const bytesOf = (content: string) => new TextEncoder().encode(content);

const world = (options: MemoryStoredAssetsOptions = {}) => {
  const fake = createFakeStorage();
  const zone: FakeStorageZone | undefined = fake.state.zones.get(ZONE);
  if (zone === undefined) throw new Error("the seed holds no such zone");
  zone.files.clear();
  zone.directories.clear();
  const memory = memoryStoredAssets(fake.state, options);
  const tree = new MemoryAssetTree();
  tree.plantDirectory(DIRECTORY);
  const access: StorageAccess = {
    region: Option.getOrThrow(regionCodeFrom("DE")),
    zone: Either.getOrThrow(zoneNameFrom(ZONE)),
    password: zonePasswordFrom(Redacted.make(zone.password)),
  };
  const requestsOf = (operation: "list" | "upload" | "remove") =>
    memory.requests
      .filter((request) => request.operation === operation)
      .map((request) => request.path);
  const layer = Layer.merge(
    Layer.succeed(StoredAssets, memory.assets),
    Layer.succeed(LocalAssets, memoryLocalAssets(tree)),
  );
  return {
    memory,
    tree,
    zone,
    access,
    layer,
    /** A file of the assets directory. */
    local: (text: string, content = text) =>
      tree.plantFile(`${DIRECTORY}/${text}`, content),
    /** A file the zone holds, as an honest upload would have left it. */
    stored: (text: string, content = text) => {
      const bytes = bytesOf(content);
      zone.files.set(text, { bytes, checksum: sha256Of(bytes) });
    },
    /** The paths the zone holds, in order. */
    held: () => [...zone.files.keys()].sort(),
    requestsOf,
    plan: () => Effect.provide(planAssets(access, DIRECTORY), layer),
  };
};

type World = ReturnType<typeof world>;

const carryOut = (w: World, planned: PlannedSync) =>
  Effect.provide(carryOutSync(planned), w.layer);

/** Plans and carries out, as a command would. */
const sync = (w: World) => Effect.flatMap(w.plan(), (p) => carryOut(w, p));

const NOTHING: SyncOutcome = {
  uploaded: [],
  unverified: [],
  failedUploads: [],
  removed: [],
  alreadyGone: [],
  failedRemovals: [],
  unchanged: [],
  keptForFolding: [],
  keptAsDirectory: [],
  foldedTogether: [],
};

const paths = (...texts: ReadonlyArray<string>) => texts.map(path);

/** Twenty names in order of path: more than are sent at one time. */
const TWENTY = Array.from(
  { length: 20 },
  (_, at) => `f${String(at).padStart(2, "0")}.txt`,
);

describe("planAssets", () => {
  effectTest(
    "walks, then lists, and plans: what to upload, what to remove, what is unchanged",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("index.html", "new");
        w.local("css/site.css");
        w.local("same.txt");
        w.stored("index.html", "old");
        w.stored("same.txt");
        w.stored("gone/old.js");
        const planned = yield* w.plan();
        expect(PlannedSync.is(planned)).toBe(true);
        expect(planned.plan.upload.map((asset) => `${asset.path}`)).toEqual([
          "css/site.css",
          "index.html",
        ]);
        expect(planned.plan.remove).toEqual(paths("gone/old.js"));
        expect(planned.plan.unchanged).toEqual(paths("same.txt"));
        expect(planned.access).toEqual(w.access);
        expect(planned.directory).toBe(DIRECTORY);
      }),
  );

  effectTest(
    "reads only: every request is a listing, and the zone is as it was",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("new.txt");
        w.stored("a/old.txt");
        yield* w.plan();
        expect(w.memory.requests).toEqual([
          { operation: "list", path: "" },
          { operation: "list", path: "a" },
        ]);
        expect(w.held()).toEqual(["a/old.txt"]);
      }),
  );

  effectTest("a walk that fails is the failure, and has cost no request", () =>
    Effect.gen(function* () {
      const w = world();
      w.local("a.txt");
      w.tree.plantLink(`${DIRECTORY}/notes.txt`, "/elsewhere/.env");
      expect(yield* Effect.flip(w.plan())).toEqual(
        new AssetLinkRefused({ path: Option.some(path("notes.txt")) }),
      );
      expect(w.memory.requests).toEqual([]);
    }),
  );

  effectTest("a listing that fails is the failure, as storage gave it", () =>
    Effect.gen(function* () {
      const w = world();
      w.local("a.txt");
      w.memory.faults.push({
        operation: "list",
        failure: new StorageUnreachable({ code: "ECONNRESET" }),
      });
      expect(yield* Effect.flip(w.plan())).toEqual(
        new StorageUnreachable({ code: "ECONNRESET" }),
      );
    }),
  );
});

describe("what the sync owns", () => {
  effectTest(
    "what the sync does not own is not entered by the walk: a link inside a dot directory does not fail the plan, and the same link outside does",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("index.html", "<p>hi</p>");
        w.tree.plantLink(`${DIRECTORY}/.git/hooks`, "/elsewhere");
        // Entered, the link would fail the walk: the plan would never be made.
        const outcome = yield* sync(w);
        expect(outcome.uploaded).toEqual(paths("index.html"));
        // The control: the same link where the sync does look.
        const control = world();
        control.local("index.html", "<p>hi</p>");
        control.tree.plantLink(`${DIRECTORY}/assets/hooks`, "/elsewhere");
        const failure = yield* Effect.flip(sync(control));
        expect(failure).toMatchObject({ _tag: "AssetLinkRefused" });
      }),
  );

  effectTest(
    "a dotfile is never uploaded, and a file beside it with no dot is",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("a/.env", "SECRET=1");
        w.local(".git/config", "[core]");
        w.local(".npmrc", "token");
        // The controls: the same names without their dot, and the one dot directory that is owned.
        w.local("a/env", "PUBLIC=1");
        w.local("git/config", "[core]");
        w.local(".well-known/security.txt", "contact");
        const outcome = yield* sync(w);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths(".well-known/security.txt", "a/env", "git/config"),
        });
        expect(w.held()).toEqual([
          ".well-known/security.txt",
          "a/env",
          "git/config",
        ]);
        expect(w.requestsOf("upload").sort()).toEqual([
          ".well-known/security.txt",
          "a/env",
          "git/config",
        ]);
      }),
  );

  effectTest(
    "a stored dot path is never listed, counted or removed, and a stored path with no dot that is not local is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("kept.txt");
        w.stored(".bunny/assets.json", "{}");
        w.stored("a/.cache/x");
        w.stored(".env", "SECRET=1");
        // The control.
        w.stored("a/cache/x");
        const outcome = yield* sync(w);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("kept.txt"),
          removed: paths("a/cache/x"),
        });
        expect(w.held()).toEqual([
          ".bunny/assets.json",
          ".env",
          "a/.cache/x",
          "kept.txt",
        ]);
        // No directory under a dot name was asked for, in the plan's listing or in the one that verifies.
        expect(new Set(w.requestsOf("list"))).toEqual(
          new Set(["", "a", "a/cache"]),
        );
        expect(w.requestsOf("remove")).toEqual(["a/cache/x"]);
      }),
  );
});

describe("carryOutSync: the uploads", () => {
  effectTest(
    "every asset is tried when one fails; then nothing is listed again and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.local(name);
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const refused = new StorageRefused({ status: 500 });
        w.memory.faults.push({
          operation: "upload",
          path: "f03.txt",
          failure: refused,
        });
        // And one whose file is gone since the walk: a failure of the directory's, not of storage's.
        w.tree.remove(`${DIRECTORY}/f11.txt`);
        const listedBefore = w.requestsOf("list").length;
        const outcome = yield* carryOut(w, planned);
        const others = TWENTY.filter(
          (name) => name !== "f03.txt" && name !== "f11.txt",
        );
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths(...others),
          failedUploads: [
            { path: path("f03.txt"), failure: refused },
            {
              path: path("f11.txt"),
              failure: new AssetsUnreadable({
                path: Option.some(path("f11.txt")),
                code: "ENOENT",
              }),
            },
          ],
        });
        expect(w.requestsOf("upload").sort()).toEqual(TWENTY);
        expect(w.held()).toEqual([...others, "stale.txt"]);
        expect(w.requestsOf("list").length).toBe(listedBefore);
        expect(w.requestsOf("remove")).toEqual([]);
      }),
  );

  const stops: ReadonlyArray<readonly [string, (w: World) => StorageFailure]> =
    [
      [
        "the zone's password refused",
        (w) => new ZonePasswordRefused({ zone: w.access.zone }),
      ],
      [
        "the endpoint refused",
        () =>
          new StorageEndpointRefused({
            reason: { kind: "api-elsewhere", by: "variable" },
          }),
      ],
      [
        "the region unsupported",
        (w) => new StorageRegionUnsupported({ region: w.access.region }),
      ],
    ];

  for (const [what, failureOf] of stops) {
    effectTest(
      `${what} stops the rest: SyncStopped holds exactly the uploads accepted before it, and nothing is removed`,
      () =>
        Effect.gen(function* () {
          const w = world();
          for (const name of TWENTY) w.local(name);
          w.stored("stale.txt");
          const planned = yield* w.plan();
          const cause = failureOf(w);
          w.memory.faults.push({
            operation: "upload",
            path: "f03.txt",
            failure: cause,
          });
          // One that had failed before the stop, for another reason.
          w.memory.faults.push({
            operation: "upload",
            path: "f01.txt",
            failure: new StorageRefused({ status: 500 }),
          });
          // The gate that fixes the order: three go through, the stopping one waits for them, and the rest that have begun never end.
          const through = ["f00.txt", "f01.txt", "f02.txt"];
          w.memory.hold = (request) => {
            if (request.operation !== "upload") return Effect.void;
            if (through.includes(request.path)) return Effect.void;
            if (request.path !== "f03.txt") return Effect.never;
            return Effect.zipRight(
              Effect.repeat(Effect.sleep("1 millis"), {
                until: () => w.held().includes("f02.txt"),
              }),
              Effect.sleep("5 millis"),
            );
          };
          const listedBefore = w.requestsOf("list").length;
          const stopped = yield* Effect.flip(carryOut(w, planned));
          // The use case has ended, and every upload it had begun with it.
          expect(stopped).toEqual(
            new SyncStopped({ cause, accepted: paths("f00.txt", "f02.txt") }),
          );
          expect(w.held()).toEqual(["f00.txt", "f02.txt", "stale.txt"]);
          // The uploads that had begun: the first of them, and one in the place of each that went through. Not one more after the stop.
          expect(w.requestsOf("upload").sort()).toEqual(
            TWENTY.slice(0, SYNC_CONCURRENCY + through.length),
          );
          expect(w.requestsOf("list").length).toBe(listedBefore);
          expect(w.requestsOf("remove")).toEqual([]);
        }),
    );
  }

  effectTest(
    `${SYNC_CONCURRENCY} uploads are under way at once, and never one more`,
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.local(name);
        const planned = yield* w.plan();
        const gate = yield* Deferred.make<void>();
        let begun = 0;
        // Held until as many as the bound have begun: fewer at a time would never open the gate. Then each takes a moment, so that one more would be seen beside them.
        w.memory.hold = (request) => {
          if (request.operation !== "upload") return Effect.void;
          begun += 1;
          return Effect.zipRight(
            begun === SYNC_CONCURRENCY
              ? Deferred.succeed(gate, undefined)
              : Effect.void,
            Effect.zipRight(Deferred.await(gate), Effect.sleep("5 millis")),
          );
        };
        const outcome = yield* carryOut(w, planned);
        expect(outcome.uploaded).toEqual(paths(...TWENTY));
        expect(w.memory.mostInFlight()).toBe(SYNC_CONCURRENCY);
      }),
  );
});

describe("carryOutSync: nothing is removed until a listing shows every upload", () => {
  /** A zone to sync to: one file to upload, one to remove. What is done to the zone once the upload is through, before it is listed again, is the case. */
  const afterTheUpload = (
    change: (w: World) => void,
    options: MemoryStoredAssetsOptions = {},
  ) =>
    Effect.gen(function* () {
      const w = world(options);
      w.local("index.html", "new");
      w.local("other.html");
      w.stored("stale.txt");
      const planned = yield* w.plan();
      w.memory.hold = (request) =>
        Effect.sync(() => {
          if (request.operation === "list") change(w);
        });
      return { w, outcome: yield* carryOut(w, planned) };
    });

  effectTest(
    "each upload listed with its length and checksum: the removals are made",
    () =>
      Effect.gen(function* () {
        const { w, outcome } = yield* afterTheUpload(() => {});
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("index.html", "other.html"),
          removed: paths("stale.txt"),
        });
        expect(w.held()).toEqual(["index.html", "other.html"]);
      }),
  );

  const lost: ReadonlyArray<readonly [string, (w: World) => void]> = [
    [
      "an upload that was accepted and left nothing",
      (w) => {
        w.zone.files.delete("index.html");
      },
    ],
    [
      "an upload listed with another checksum",
      (w) => w.stored("index.html", "NEW"),
    ],
    [
      "an upload listed with no checksum",
      (w) => {
        w.zone.files.set("index.html", {
          bytes: bytesOf("new"),
          checksum: null,
        });
      },
    ],
    [
      "an upload listed with another length",
      (w) => {
        w.zone.files.set("index.html", {
          bytes: bytesOf("new and more"),
          checksum: sha256Of(bytesOf("new")),
        });
      },
    ],
  ];

  for (const [what, change] of lost) {
    effectTest(`${what} is unverified, and nothing is removed`, () =>
      Effect.gen(function* () {
        const { w, outcome } = yield* afterTheUpload(change);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("index.html", "other.html"),
          unverified: paths("index.html"),
        });
        expect(w.held()).toContain("stale.txt");
        expect(w.requestsOf("remove")).toEqual([]);
      }),
    );
  }

  effectTest(
    "failed uploads are answered in order of path, whatever order they failed in",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.local(name);
        const planned = yield* w.plan();
        const refused = new StorageRefused({ status: 500 });
        for (const name of ["f02.txt", "f17.txt"]) {
          w.memory.faults.push({
            operation: "upload",
            path: name,
            failure: refused,
          });
        }
        // The earlier path fails last: it waits until the later one was asked for.
        w.memory.hold = (request) =>
          request.operation === "upload" && request.path === "f02.txt"
            ? Effect.asVoid(
                Effect.repeat(Effect.sleep("1 millis"), {
                  until: () => w.requestsOf("upload").includes("f17.txt"),
                }),
              )
            : Effect.void;
        const outcome = yield* carryOut(w, planned);
        expect(outcome.failedUploads.map((failed) => `${failed.path}`)).toEqual(
          ["f02.txt", "f17.txt"],
        );
      }),
  );

  effectTest(
    "every upload accepted and the zone then lists as empty: all are unverified, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("a.txt");
        w.local("b.txt");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        // The storage accepts each upload and keeps nothing: what a redirect that turned a PUT into a GET would leave.
        w.memory.hold = (request) =>
          request.operation === "list" && w.requestsOf("upload").length > 0
            ? Effect.sync(() => w.zone.files.clear())
            : Effect.void;
        const outcome = yield* carryOut(w, planned);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("a.txt", "b.txt"),
          unverified: paths("a.txt", "b.txt"),
        });
        expect(w.requestsOf("remove")).toEqual([]);
      }),
  );

  effectTest(
    "a file changed since the walk at the same length, on storage that does not hold a body to its checksum: accepted, then unverified, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world({ ignoresChecksum: true });
        w.local("index.html", "as walked");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        // The same length, so the read notices nothing.
        w.local("index.html", "as it is!");
        expect(yield* carryOut(w, planned)).toEqual({
          ...NOTHING,
          uploaded: paths("index.html"),
          unverified: paths("index.html"),
        });
        expect(w.held()).toEqual(["index.html", "stale.txt"]);
      }),
  );

  effectTest(
    "the same file on storage that does hold a body to its checksum: the upload fails, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("index.html", "as walked");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        w.local("index.html", "as it is!");
        expect(yield* carryOut(w, planned)).toEqual({
          ...NOTHING,
          failedUploads: [
            {
              path: path("index.html"),
              failure: new StorageRefused({ status: 400 }),
            },
          ],
        });
        expect(w.held()).toEqual(["stale.txt"]);
      }),
  );

  effectTest(
    "the listing that verifies fails: SyncStopped with every upload accepted, and nothing removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.local(name);
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const cause = new StorageUnreachable({ code: "ECONNRESET" });
        w.memory.faults.push({ operation: "list", failure: cause });
        expect(yield* Effect.flip(carryOut(w, planned))).toEqual(
          new SyncStopped({ cause, accepted: paths(...TWENTY) }),
        );
        expect(w.held()).toEqual([...TWENTY, "stale.txt"]);
        expect(w.requestsOf("remove")).toEqual([]);
      }),
  );

  effectTest(
    "a plan with nothing to upload lists nothing again, and removes",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("same.txt");
        w.stored("same.txt");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const listedBefore = w.requestsOf("list").length;
        expect(listedBefore).toBe(1);
        expect(yield* carryOut(w, planned)).toEqual({
          ...NOTHING,
          unchanged: paths("same.txt"),
          removed: paths("stale.txt"),
        });
        expect(w.requestsOf("list").length).toBe(listedBefore);
        expect(w.held()).toEqual(["same.txt"]);
      }),
  );
});

describe("carryOutSync: the removals", () => {
  effectTest(
    "a removal that fails does not stop the others, and one that finds nothing is counted as already gone",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("kept.txt");
        w.stored("kept.txt");
        for (const name of TWENTY) w.stored(name);
        const planned = yield* w.plan();
        const refused = new StorageRefused({ status: 500 });
        w.memory.faults.push({
          operation: "remove",
          path: "f03.txt",
          failure: refused,
        });
        // Even the failure that stops the uploads does not stop the removals: each is tried.
        const password = new ZonePasswordRefused({ zone: w.access.zone });
        w.memory.faults.push({
          operation: "remove",
          path: "f05.txt",
          failure: password,
        });
        // Removed by someone else since the plan.
        w.zone.files.delete("f07.txt");
        w.zone.files.delete("f19.txt");
        const outcome = yield* carryOut(w, planned);
        const removed = TWENTY.filter(
          (name) =>
            !["f03.txt", "f05.txt", "f07.txt", "f19.txt"].includes(name),
        );
        expect(outcome).toEqual({
          ...NOTHING,
          unchanged: paths("kept.txt"),
          removed: paths(...removed),
          alreadyGone: paths("f07.txt", "f19.txt"),
          failedRemovals: [
            { path: path("f03.txt"), failure: refused },
            { path: path("f05.txt"), failure: password },
          ],
        });
        expect(w.requestsOf("remove").sort()).toEqual(TWENTY);
        expect(w.held()).toEqual(["f03.txt", "f05.txt", "kept.txt"]);
      }),
  );

  effectTest(
    `${SYNC_CONCURRENCY} removals are under way at once, and never one more`,
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.stored(name);
        const planned = yield* w.plan();
        const gate = yield* Deferred.make<void>();
        let begun = 0;
        w.memory.hold = (request) => {
          if (request.operation !== "remove") return Effect.void;
          begun += 1;
          return Effect.zipRight(
            begun === SYNC_CONCURRENCY
              ? Deferred.succeed(gate, undefined)
              : Effect.void,
            Effect.zipRight(Deferred.await(gate), Effect.sleep("5 millis")),
          );
        };
        const outcome = yield* carryOut(w, planned);
        expect(outcome.removed).toEqual(paths(...TWENTY));
        expect(w.memory.mostInFlight()).toBe(SYNC_CONCURRENCY);
      }),
  );
});

describe("carryOutSync: names that a server might fold", () => {
  effectTest(
    "on storage that folds names, replacing index.html by Index.html leaves the new file there, and keptForFolding names the old one",
    () =>
      Effect.gen(function* () {
        const w = world({ foldsNames: true });
        w.stored("index.html", "old");
        w.local("Index.html", "new");
        const outcome = yield* sync(w);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("Index.html"),
          keptForFolding: paths("index.html"),
        });
        expect(w.held()).toEqual(["Index.html"]);
        expect(w.zone.files.get("Index.html")?.bytes).toEqual(bytesOf("new"));
        expect(w.requestsOf("remove")).toEqual([]);
      }),
  );

  effectTest(
    "the control: on that storage, the removal the fence spares would have deleted the file just uploaded",
    () =>
      Effect.gen(function* () {
        const w = world({ foldsNames: true });
        w.stored("Index.html", "new");
        expect(
          yield* w.memory.assets.remove(w.access, path("index.html")),
        ).toBe(true);
        expect(w.held()).toEqual([]);
      }),
  );

  effectTest(
    "on storage that does not fold, both stay, and the outcome names the stale one",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.stored("index.html", "old");
        w.local("Index.html", "new");
        w.local("a.txt");
        w.local("A.txt");
        const outcome = yield* sync(w);
        expect(outcome).toEqual({
          ...NOTHING,
          uploaded: paths("A.txt", "Index.html", "a.txt"),
          keptForFolding: paths("index.html"),
          foldedTogether: [paths("A.txt", "a.txt")],
        });
        expect(w.held()).toEqual([
          "A.txt",
          "Index.html",
          "a.txt",
          "index.html",
        ]);
      }),
  );
});

describe("carryOutSync: again, and cut short", () => {
  effectTest(
    "a second plan after one that was carried out is empty, and carrying it out sends nothing",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("index.html", "new");
        w.local("a/b/c.txt");
        w.local("same.txt");
        w.stored("index.html", "old");
        w.stored("same.txt");
        w.stored("stale/old.txt");
        expect(yield* sync(w)).toEqual({
          ...NOTHING,
          uploaded: paths("a/b/c.txt", "index.html"),
          unchanged: paths("same.txt"),
          removed: paths("stale/old.txt"),
        });
        const again = yield* w.plan();
        expect(again.plan).toEqual({
          upload: [],
          remove: [],
          unchanged: paths("a/b/c.txt", "index.html", "same.txt"),
          keptForFolding: [],
          keptAsDirectory: [],
          foldedTogether: [],
        });
        const sent = w.memory.requests.length;
        expect(yield* carryOut(w, again)).toEqual({
          ...NOTHING,
          unchanged: paths("a/b/c.txt", "index.html", "same.txt"),
        });
        expect(w.memory.requests.length).toBe(sent);
      }),
  );

  effectTest(
    "interrupted during the uploads: those under way are cut, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.local(name);
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const begun = yield* Deferred.make<void>();
        let cut = 0;
        w.memory.hold = (request) => {
          if (request.operation !== "upload") return Effect.void;
          if (request.path === "f00.txt") return Effect.void;
          return Effect.zipRight(
            Deferred.succeed(begun, undefined),
            Effect.onInterrupt(Effect.never, () =>
              Effect.sync(() => {
                cut += 1;
              }),
            ),
          );
        };
        const fiber = yield* Effect.fork(carryOut(w, planned));
        yield* Deferred.await(begun);
        yield* Effect.sleep("5 millis");
        const exit = yield* Fiber.interrupt(fiber);
        // Asserted once the fiber has ended.
        expect(Exit.isInterrupted(exit)).toBe(true);
        expect(cut).toBe(SYNC_CONCURRENCY);
        expect(w.requestsOf("remove")).toEqual([]);
        expect(w.held()).toEqual(["f00.txt", "stale.txt"]);
      }),
  );
});

describe("a PlannedSync is what planAssets made, and stays so", () => {
  const planned = (w: World) =>
    Effect.gen(function* () {
      w.local("new.txt");
      w.stored("stale.txt");
      const made = yield* w.plan();
      const sent = w.memory.requests.length;
      return { made, sent };
    });

  const dies = (w: World, forged: PlannedSync, sent: number) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(carryOut(w, forged));
      expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
        "planAssets did not make",
      );
      // Nothing was sent, and the zone is as it was.
      expect(w.memory.requests.length).toBe(sent);
      expect(w.held()).toEqual(["stale.txt"]);
    });

  effectTest(
    "an object of the same shape, cast, with a removal made by hand: carryOutSync dies, and the store is not touched",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { made, sent } = yield* planned(w);
        const shape: Pick<PlannedSync, "access" | "directory" | "plan"> = {
          access: made.access,
          directory: made.directory,
          plan: { ...made.plan, upload: [], remove: paths("stale.txt") },
        };
        const forged = shape as PlannedSync;
        yield* dies(w, forged, sent);
      }),
  );

  effectTest(
    "a copy of a genuine one made with Object.assign: carryOutSync dies, and the store is not touched",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { made, sent } = yield* planned(w);
        yield* dies(w, Object.assign({}, made), sent);
      }),
  );

  effectTest("the control: the genuine one is carried out", () =>
    Effect.gen(function* () {
      const w = world();
      const { made } = yield* planned(w);
      expect(yield* carryOut(w, made)).toEqual({
        ...NOTHING,
        uploaded: paths("new.txt"),
        removed: paths("stale.txt"),
      });
      expect(w.held()).toEqual(["new.txt"]);
    }),
  );

  effectTest(
    "nothing of it can be changed once it is made: not a list, not an asset, not the zone",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { made } = yield* planned(w);
        expect(Object.isFrozen(made)).toBe(true);
        // Each passes the compiler, by a copy of the reference that is not read-only, and is refused.
        const remove: AssetPath[] = [];
        const upload: unknown[] = [];
        expect(() =>
          Object.assign(made.plan.remove, remove.concat(paths("kept.txt"))),
        ).toThrow();
        expect(() =>
          Array.prototype.push.call(made.plan.remove, "x"),
        ).toThrow();
        expect(() =>
          Array.prototype.push.call(made.plan.upload, upload),
        ).toThrow();
        expect(() => Array.prototype.pop.call(made.plan.upload)).toThrow();
        expect(() =>
          Array.prototype.push.call(made.plan.unchanged, "x"),
        ).toThrow();
        expect(() =>
          Array.prototype.push.call(made.plan.keptForFolding, "x"),
        ).toThrow();
        expect(() =>
          Array.prototype.push.call(made.plan.foldedTogether, []),
        ).toThrow();
        expect(() => Object.assign(made.plan, { remove: [] })).toThrow();
        expect(() =>
          Object.assign(made.plan.upload[0] ?? {}, { path: path("evil.txt") }),
        ).toThrow();
        expect(() =>
          Object.assign(made.access, { zone: "another-zone" }),
        ).toThrow();
        expect(() => Object.assign(made, { directory: "/etc" })).toThrow();
        expect(made.plan.remove).toEqual(paths("stale.txt"));
        expect(made.access.zone).toBe(w.access.zone);
      }),
  );

  test("it cannot be made with another token", () => {
    const w = world();
    expect(() =>
      Reflect.construct(PlannedSync, [
        Symbol("PlannedSync"),
        w.access,
        DIRECTORY,
        {
          upload: [],
          remove: [],
          unchanged: [],
          keptForFolding: [],
          keptAsDirectory: [],
          foldedTogether: [],
        },
      ]),
    ).toThrow("made by planAssets");
  });

  effectTest(
    "freezing reaches nothing the caller still holds: the access handed in can still be changed, and the plan does not follow",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("new.txt");
        const access = { ...w.access };
        const made = yield* Effect.provide(
          planAssets(access, DIRECTORY),
          w.layer,
        );
        expect(Object.isFrozen(access)).toBe(false);
        Object.assign(access, {
          zone: Either.getOrThrow(zoneNameFrom("another-zone")),
        });
        expect(made.access.zone).toBe(w.access.zone);
      }),
  );
});

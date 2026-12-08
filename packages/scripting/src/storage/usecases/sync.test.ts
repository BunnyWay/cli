import { describe, expect, test } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import {
  Cause,
  Chunk,
  Clock,
  Deferred,
  Duration,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  TestClock,
} from "effect";
import { assetsDirectoryForTest } from "../../testing/assets-directory.ts";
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
import {
  type AssetPath,
  assetPathFrom,
  shownName,
} from "../domain/asset-path.ts";
import {
  StorageAnswerUnread,
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  StoredListingTooLarge,
  StoredNameRefused,
  ZoneMarkedForAnother,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import {
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  AssetsTooMany,
  AssetsUnreadable,
  LOCAL_FILES_LIMIT,
} from "../domain/local-failures.ts";
import {
  MARKER_LIMIT,
  MARKER_PATH,
  type MarkedScript,
  markedScriptFrom,
  markerBytes,
  type SyncStanding,
} from "../domain/marker.ts";
import type { ConsentReason } from "../domain/sync-plan.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";
import { ZoneMarker } from "../ports/zone-marker.ts";
import {
  carryOutSync,
  SYNC_CONCURRENCY,
  SyncNotConsented,
  type SyncOutcome,
  SyncStopped,
} from "./carry-out-sync.ts";
import {
  type CreatedZoneWait,
  PlannedSync,
  planCreatedZoneSync,
  planZoneSync,
} from "./plan-zone-sync.ts";

/**
 * The use cases of a sync, on the in-memory ports: a file tree held in
 * memory, and the fake storage host's store with nothing listening. The
 * in-memory storage keeps one log of requests for the files and the
 * marker, which is how a test says what came before what.
 */

const ZONE = "assets";
/** Where the assets directory is in the tree. */
const PLACE = "/work/assets";
const DIRECTORY = assetsDirectoryForTest("/work", "assets");
/** The script the syncs of this file are for, and another. Invented ids. */
const SCRIPT: MarkedScript = Option.getOrThrow(markedScriptFrom(1001));
const OTHER: MarkedScript = Option.getOrThrow(markedScriptFrom(2002));

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const bytesOf = (content: string) => new TextEncoder().encode(content);

type Operation = "list" | "upload" | "remove" | "readMarker" | "writeMarker";

/**
 * A zone that holds nothing, and an assets directory that holds nothing.
 * The zone is marked for `SCRIPT` unless `marked` says otherwise: `none`
 * leaves it with no marker, and bytes are put at the marker's path as
 * they are.
 */
const world = (
  options: MemoryStoredAssetsOptions & {
    readonly marked?: "none" | Uint8Array;
  } = {},
) => {
  const fake = createFakeStorage();
  const zone: FakeStorageZone | undefined = fake.state.zones.get(ZONE);
  if (zone === undefined) throw new Error("the seed holds no such zone");
  zone.files.clear();
  zone.directories.clear();
  const marked = options.marked ?? markerBytes(SCRIPT);
  if (marked !== "none") {
    zone.files.set(MARKER_PATH, { bytes: marked, checksum: sha256Of(marked) });
  }
  const memory = memoryStoredAssets(fake.state, options);
  const tree = new MemoryAssetTree();
  tree.plantDirectory(PLACE);
  const access: StorageAccess = {
    region: Option.getOrThrow(regionCodeFrom("DE")),
    zone: Either.getOrThrow(zoneNameFrom(ZONE)),
    password: zonePasswordFrom(Redacted.make(zone.password)),
  };
  const requestsOf = (operation: Operation) =>
    memory.requests
      .filter((request) => request.operation === operation)
      .map((request) => request.path);
  const layer = Layer.mergeAll(
    Layer.succeed(StoredAssets, memory.assets),
    Layer.succeed(ZoneMarker, memory.marker),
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
      tree.plantFile(`${PLACE}/${text}`, content),
    /** A file the zone holds, as an honest upload would have left it. */
    stored: (text: string, content = text) => {
      const bytes = bytesOf(content);
      zone.files.set(text, { bytes, checksum: sha256Of(bytes) });
    },
    /** The paths the zone holds, in order, the marker aside. */
    held: () =>
      [...zone.files.keys()].filter((at) => at !== MARKER_PATH).sort(),
    /** What is at the marker's path, as text; none when nothing is. */
    marker: () =>
      Option.map(Option.fromNullable(zone.files.get(MARKER_PATH)), (file) =>
        new TextDecoder().decode(file.bytes),
      ),
    requestsOf,
    /** The operations the storage was sent, in the order they began. */
    operations: () => memory.requests.map((request) => request.operation),
    plan: (script: MarkedScript = SCRIPT) =>
      Effect.provide(planZoneSync(access, DIRECTORY, script), layer),
  };
};

type World = ReturnType<typeof world>;

/** Carries out with a yes to whatever the plan asks, unless the case says otherwise. */
const carryOut = (w: World, planned: PlannedSync, consented = true) =>
  Effect.provide(carryOutSync(planned, { consented }), w.layer);

/** Plans and carries out, as a command would once it was answered yes. */
const sync = (w: World) => Effect.flatMap(w.plan(), (p) => carryOut(w, p));

const NOTHING: SyncOutcome = {
  uploaded: [],
  unverified: [],
  failedUploads: [],
  removed: [],
  alreadyGone: [],
  failedRemovals: [],
  notTried: [],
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

describe("planZoneSync", () => {
  effectTest(
    "reads the marker, walks, then lists, and plans: what to upload, what to remove, what is unchanged",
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
        expect(planned.script).toBe(SCRIPT);
        expect(planned.standing).toBe("ours");
        expect(planned.consent).toEqual([]);
      }),
  );

  effectTest(
    "reads only: the marker's read, then listings, and the zone is as it was",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("new.txt");
        w.stored("a/old.txt");
        yield* w.plan();
        expect(w.memory.requests).toEqual([
          { operation: "readMarker", path: ".bunny/assets.json" },
          { operation: "list", path: "" },
          { operation: "list", path: "a" },
        ]);
        expect(w.held()).toEqual(["a/old.txt"]);
        expect(w.marker()).toEqual(
          Option.some('{"version":1,"script":1001}\n'),
        );
      }),
  );

  effectTest(
    "a walk that fails is the failure, and has cost the marker's read and no listing",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("a.txt");
        w.tree.plantLink(`${PLACE}/notes.txt`, "/elsewhere/.env");
        expect(yield* Effect.flip(w.plan())).toEqual(
          new AssetLinkRefused({ path: Option.some(path("notes.txt")) }),
        );
        expect(w.operations()).toEqual(["readMarker"]);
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

describe("planCreatedZoneSync: a zone this run created, while storage refuses its password", () => {
  type Failure = Effect.Effect.Error<ReturnType<typeof planCreatedZoneSync>>;

  /**
   * A world whose storage requests, walks and waits are logged with the
   * test clock's time at which each began, and the use case over it.
   */
  const clockedWorld = (
    options: MemoryStoredAssetsOptions & {
      readonly marked?: "none" | Uint8Array;
    } = {},
  ) => {
    const w = world(options);
    const timeline: Array<readonly [number, string]> = [];
    const waits: CreatedZoneWait[] = [];
    const noted = (what: string) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.sync(() => void timeline.push([now, what])),
      );
    w.memory.hold = (request) => noted(request.operation);
    const local = memoryLocalAssets(w.tree);
    const layer = Layer.mergeAll(
      Layer.succeed(StoredAssets, w.memory.assets),
      Layer.succeed(ZoneMarker, w.memory.marker),
      Layer.succeed(LocalAssets, {
        ...local,
        walk: (directory, owns) =>
          Effect.zipRight(noted("walk"), local.walk(directory, owns)),
      }),
    );
    return {
      ...w,
      timeline,
      waits,
      /** When each read of the marker began, in milliseconds of the test clock. */
      reads: () =>
        timeline.filter(([, what]) => what === "readMarker").map(([at]) => at),
      created: () =>
        Effect.provide(
          planCreatedZoneSync(w.access, DIRECTORY, SCRIPT, (wait) =>
            Effect.zipRight(
              noted(`wait before attempt ${wait.next}`),
              Effect.sync(() => void waits.push(wait)),
            ),
          ),
          layer,
        ),
    };
  };

  const refusedBy = (w: World) =>
    new ZonePasswordRefused({ zone: w.access.zone });

  effectTest.clocked(
    "refused twice, then accepted: the plan planZoneSync makes, after waits of 1 s and 2 s, each said before it",
    () =>
      Effect.gen(function* () {
        const w = clockedWorld();
        w.local("index.html", "new");
        w.local("same.txt");
        w.stored("index.html", "old");
        w.stored("same.txt");
        w.stored("gone.txt");
        w.memory.faults.push({
          operation: "readMarker",
          failure: refusedBy(w),
          times: 2,
        });
        const fiber = yield* Effect.fork(w.created());
        yield* TestClock.adjust("999 millis");
        expect(w.reads()).toEqual([0]);
        yield* TestClock.adjust("1 millis");
        expect(w.reads()).toEqual([0, 1000]);
        yield* TestClock.adjust("2 seconds");
        const planned = yield* Fiber.join(fiber);
        expect(w.reads()).toEqual([0, 1000, 3000]);
        expect(w.waits).toEqual([
          {
            next: 2,
            attempts: 10,
            wait: Duration.seconds(1),
            total: Duration.seconds(31),
          },
          {
            next: 3,
            attempts: 10,
            wait: Duration.seconds(2),
            total: Duration.seconds(31),
          },
        ]);
        // The control: the zone planned again at once, with nothing refused.
        expect(planned).toEqual(yield* w.plan());
        expect(planned.plan.remove).toEqual(paths("gone.txt"));
      }),
  );

  effectTest.clocked(
    "refused every time: ten reads of the marker, nine waits said, and the refusal once 31 s have passed",
    () =>
      Effect.gen(function* () {
        const w = clockedWorld();
        w.memory.faults.push({
          operation: "readMarker",
          failure: refusedBy(w),
        });
        const fiber = yield* Effect.fork(
          Effect.zip(Effect.flip(w.created()), Clock.currentTimeMillis),
        );
        yield* TestClock.adjust("30999 millis");
        expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true);
        yield* TestClock.adjust("1 millis");
        const [failure, endedAt] = yield* Fiber.join(fiber);
        expect(failure).toEqual(refusedBy(w));
        expect(endedAt).toBe(31_000);
        expect(w.reads()).toEqual([
          0, 1000, 3000, 7000, 11_000, 15_000, 19_000, 23_000, 27_000, 31_000,
        ]);
        // Each wait compared whole, and none after the tenth attempt.
        expect(w.waits).toEqual(
          [1, 2, 4, 4, 4, 4, 4, 4, 4].map((seconds, at) => ({
            next: at + 2,
            attempts: 10,
            wait: Duration.seconds(seconds),
            total: Duration.seconds(31),
          })),
        );
        expect(Chunk.toReadonlyArray(yield* TestClock.sleeps())).toEqual([]);
      }),
  );

  effectTest.clocked(
    "accepted at once: one read of the marker, and no wait said",
    () =>
      Effect.gen(function* () {
        const w = clockedWorld();
        w.local("index.html");
        const planned = yield* w.created();
        expect(planned.plan.upload.map((asset) => `${asset.path}`)).toEqual([
          "index.html",
        ]);
        expect(w.reads()).toEqual([0]);
        expect(w.waits).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a refusal of the listing, once the marker was read, is tried again from the marker: the whole plan, walk included",
    () =>
      Effect.gen(function* () {
        const w = clockedWorld();
        w.local("index.html");
        w.memory.faults.push({
          operation: "list",
          failure: refusedBy(w),
          times: 1,
        });
        const fiber = yield* Effect.fork(w.created());
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(fiber);
        expect(w.timeline).toEqual([
          [0, "readMarker"],
          [0, "walk"],
          [0, "list"],
          [0, "wait before attempt 2"],
          [1000, "readMarker"],
          [1000, "walk"],
          [1000, "list"],
        ]);
      }),
  );

  type ClockedWorld = ReturnType<typeof clockedWorld>;

  /** How a failure of the channel is brought about, and what it is; or why planning cannot raise it. */
  type Row =
    | {
        readonly options?: { readonly marked?: "none" | Uint8Array };
        /** Arranges the world so that every attempt that gets past the marker's refusal fails so. */
        readonly arrange: (w: ClockedWorld) => void;
        readonly failure: (w: ClockedWorld) => Failure;
      }
    | { readonly notRaised: string };

  /** A storage failure on every request of one operation, after any fault already pushed. */
  const storageFails = (
    operation: "readMarker" | "list",
    failure: (w: ClockedWorld) => StorageFailure,
  ): Row => ({
    arrange: (w) => {
      w.local("index.html");
      w.memory.faults.push({ operation, failure: failure(w) });
    },
    failure,
  });

  const rows: {
    readonly [T in Exclude<Failure["_tag"], "ZonePasswordRefused">]: Row;
  } = {
    StorageRefused: storageFails(
      "readMarker",
      () => new StorageRefused({ status: 500 }),
    ),
    StorageUnreachable: storageFails(
      "readMarker",
      () => new StorageUnreachable({ code: "ECONNRESET" }),
    ),
    StorageRegionUnsupported: storageFails(
      "readMarker",
      (w) => new StorageRegionUnsupported({ region: w.access.region }),
    ),
    StorageEndpointRefused: storageFails(
      "readMarker",
      () =>
        new StorageEndpointRefused({
          reason: { kind: "api-elsewhere", by: "variable" },
        }),
    ),
    StorageAnswerUnread: storageFails("list", () => new StorageAnswerUnread()),
    StoredListingTooLarge: storageFails(
      "list",
      () => new StoredListingTooLarge(),
    ),
    StoredNameRefused: storageFails(
      "list",
      () =>
        new StoredNameRefused({
          directory: Option.none(),
          name: shownName("a\\b"),
        }),
    ),
    ZoneMarkedForAnother: {
      options: { marked: markerBytes(OTHER) },
      arrange: () => {},
      failure: (w) => new ZoneMarkedForAnother({ zone: w.access.zone }),
    },
    ZoneMarkerUnreadable: {
      options: { marked: bytesOf("{}\n") },
      arrange: () => {},
      failure: (w) => new ZoneMarkerUnreadable({ zone: w.access.zone }),
    },
    AssetsUnreadable: {
      arrange: (w) => {
        w.local("secret.txt");
        w.tree.forbid(`${PLACE}/secret.txt`);
      },
      failure: () =>
        new AssetsUnreadable({
          path: Option.some(path("secret.txt")),
          code: "EACCES",
        }),
    },
    AssetLinkRefused: {
      arrange: (w) => w.tree.plantLink(`${PLACE}/notes.txt`, "/elsewhere"),
      failure: () =>
        new AssetLinkRefused({ path: Option.some(path("notes.txt")) }),
    },
    AssetNotAFile: {
      arrange: (w) => w.tree.plantOther(`${PLACE}/pipe`),
      failure: () => new AssetNotAFile({ path: path("pipe") }),
    },
    AssetNameRefused: {
      arrange: (w) => w.local("a\\b"),
      failure: () =>
        new AssetNameRefused({
          directory: Option.none(),
          name: shownName("a\\b"),
        }),
    },
    AssetsTooMany: {
      arrange: (w) => {
        for (let at = 0; at <= LOCAL_FILES_LIMIT; at += 1) {
          w.local(`f${at}.txt`, "");
        }
      },
      failure: () => new AssetsTooMany(),
    },
    AssetChanged: {
      notRaised:
        "only `read` raises it, when a walked file has grown shorter since the walk; planning walks and hashes, and never calls `read`",
    },
  };

  for (const [tag, row] of Object.entries(rows)) {
    // Listed with why planning cannot raise it, and not faked.
    if ("notRaised" in row) continue;
    for (const refusedFirst of [false, true]) {
      effectTest.clocked(
        refusedFirst
          ? `${tag} after one refusal stops at once: one read of the marker more and no more, and the one wait said is the refusal's`
          : `${tag} on the first attempt stops at once: one read of the marker, and no wait said`,
        () =>
          Effect.gen(function* () {
            const w = clockedWorld(row.options);
            if (refusedFirst) {
              w.memory.faults.push({
                operation: "readMarker",
                failure: refusedBy(w),
                times: 1,
              });
            }
            row.arrange(w);
            const fiber = yield* Effect.fork(Effect.flip(w.created()));
            // Long past every wait there is.
            yield* TestClock.adjust("1 minute");
            expect(yield* Fiber.join(fiber)).toEqual(row.failure(w));
            expect(w.reads()).toEqual(refusedFirst ? [0, 1000] : [0]);
            expect(w.waits.map((wait) => wait.next)).toEqual(
              refusedFirst ? [2] : [],
            );
          }),
      );
    }
  }
});

describe("what the sync owns", () => {
  effectTest(
    "what the sync does not own is not entered by the walk: a link inside a dot directory does not fail the plan, and the same link outside does",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("index.html", "<p>hi</p>");
        w.tree.plantLink(`${PLACE}/.git/hooks`, "/elsewhere");
        // Entered, the link would fail the walk: the plan would never be made.
        const outcome = yield* sync(w);
        expect(outcome.uploaded).toEqual(paths("index.html"));
        // The control: the same link where the sync does look.
        const control = world();
        control.local("index.html", "<p>hi</p>");
        control.tree.plantLink(`${PLACE}/assets/hooks`, "/elsewhere");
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
        w.stored(".bunny/other.json", "{}");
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
          ".bunny/other.json",
          ".env",
          "a/.cache/x",
          "kept.txt",
        ]);
        // The marker is under a dot name too: it is as it was.
        expect(w.marker()).toEqual(
          Option.some('{"version":1,"script":1001}\n'),
        );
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
        w.tree.remove(`${PLACE}/f11.txt`);
        const listedBefore = w.requestsOf("list").length;
        const outcome = yield* carryOut(w, planned);
        const others = TWENTY.filter(
          (name) => name !== "f03.txt" && name !== "f11.txt",
        );
        expect(outcome).toEqual({
          ...NOTHING,
          notTried: paths("stale.txt"),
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
          notTried: paths("stale.txt"),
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
          notTried: paths("stale.txt"),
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
          notTried: paths("stale.txt"),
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
          notTried: paths("stale.txt"),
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

describe("a PlannedSync is what planZoneSync made, and stays so", () => {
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
        "planZoneSync did not make",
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
        const shape: Pick<
          PlannedSync,
          "access" | "directory" | "script" | "standing" | "plan" | "consent"
        > = {
          access: made.access,
          directory: made.directory,
          script: made.script,
          standing: "ours",
          plan: { ...made.plan, upload: [], remove: paths("stale.txt") },
          consent: [],
        };
        // The cast is the forgery: it hides that the object has no private field, which is what carryOutSync checks.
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
        expect(() => Object.assign(made, { standing: "ours" })).toThrow();
        expect(() => Object.assign(made, { consent: [] })).toThrow();
        expect(() => Object.assign(made, { script: OTHER })).toThrow();
        expect(() => Array.prototype.pop.call(made.consent)).toThrow();
        expect(() => Object.assign(made.directory, { root: "/etc" })).toThrow();
        expect(made.plan.remove).toEqual(paths("stale.txt"));
        expect(made.access.zone).toBe(w.access.zone);
      }),
  );

  test("it cannot be made with another token", () => {
    const w = world();
    expect(() =>
      Reflect.construct(PlannedSync, [
        Symbol("PlannedSync"),
        {
          access: w.access,
          directory: DIRECTORY,
          script: SCRIPT,
          standing: "ours",
          plan: {
            upload: [],
            remove: [],
            unchanged: [],
            keptForFolding: [],
            keptAsDirectory: [],
            foldedTogether: [],
          },
          consent: [],
        },
      ]),
    ).toThrow("made by planZoneSync");
  });

  effectTest(
    "freezing reaches nothing the caller still holds: the access handed in can still be changed, and the plan does not follow",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("new.txt");
        const access = { ...w.access };
        const made = yield* Effect.provide(
          planZoneSync(access, DIRECTORY, SCRIPT),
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

describe("planZoneSync: the marker decides before anything is listed", () => {
  const text = (content: string) => bytesOf(content);

  effectTest(
    "a zone marked for another script is refused before the walk and before any listing, whatever it holds",
    () =>
      Effect.gen(function* () {
        const w = world({ marked: markerBytes(OTHER) });
        w.local("index.html");
        w.stored("theirs.html");
        // A link that would fail the walk: the walk is not reached.
        w.tree.plantLink(`${PLACE}/notes.txt`, "/elsewhere/.env");
        expect(yield* Effect.flip(w.plan())).toEqual(
          new ZoneMarkedForAnother({ zone: w.access.zone }),
        );
        expect(w.memory.requests).toEqual([
          { operation: "readMarker", path: ".bunny/assets.json" },
        ]);
        expect(w.held()).toEqual(["theirs.html"]);
      }),
  );

  const unreadable: ReadonlyArray<readonly [string, Uint8Array]> = [
    ["an empty file", new Uint8Array()],
    ["text that is not JSON", text("not a marker\n")],
    ["an object of another shape", text("{}\n")],
    ["another version", text('{"version":2,"script":1001}\n')],
    ["a key more", text('{"version":1,"script":1001,"owner":"me"}\n')],
    ["a script that is no id", text('{"version":1,"script":"1001"}\n')],
    ["bytes that are not UTF-8", new Uint8Array([0xff, 0xfe, 0x00])],
    [
      "a file longer than a marker is read",
      text(`{"version":1,"script":1001}${" ".repeat(MARKER_LIMIT)}`),
    ],
  ];

  for (const [what, bytes] of unreadable) {
    effectTest(
      `${what} at the marker's path is refused before any listing`,
      () =>
        Effect.gen(function* () {
          const w = world({ marked: bytes });
          w.local("index.html");
          expect(yield* Effect.flip(w.plan())).toEqual(
            new ZoneMarkerUnreadable({ zone: w.access.zone }),
          );
          expect(w.operations()).toEqual(["readMarker"]);
        }),
    );
  }

  effectTest(
    "the control: the same zone marked for this script, and with no marker, is listed and planned",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly ["none" | Uint8Array, SyncStanding]
        > = [
          [markerBytes(SCRIPT), "ours"],
          ["none", "unmarked"],
        ];
        for (const [marked, standing] of rows) {
          const w = world({ marked });
          w.local("index.html");
          expect((yield* w.plan()).standing).toBe(standing);
          expect(w.operations()).toEqual(["readMarker", "list"]);
        }
      }),
  );

  effectTest(
    "a marker that cannot be read from storage is storage's failure, and nothing is listed",
    () =>
      Effect.gen(function* () {
        const w = world();
        const cause = new StorageUnreachable({ code: "ECONNRESET" });
        w.memory.faults.push({ operation: "readMarker", failure: cause });
        expect(yield* Effect.flip(w.plan())).toEqual(cause);
        expect(w.operations()).toEqual(["readMarker"]);
      }),
  );

  effectTest(
    "a directory that judgedDirectory did not make: planZoneSync dies before the marker is read",
    () =>
      Effect.gen(function* () {
        const w = world();
        // The cast is the forgery: an object of the directory's shape, with no private field.
        const forged = {
          root: DIRECTORY.root,
          relative: DIRECTORY.relative,
        } as typeof DIRECTORY;
        const exit = yield* Effect.exit(
          Effect.provide(planZoneSync(w.access, forged, SCRIPT), w.layer),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(w.memory.requests).toEqual([]);
      }),
  );
});

describe("planZoneSync: what needs a yes", () => {
  type Setup = (w: World) => void;
  const rows: ReadonlyArray<
    readonly [
      what: string,
      marked: "ours" | "none",
      setup: Setup,
      consent: ReadonlyArray<ConsentReason>,
    ]
  > = [
    ["an unmarked zone that holds nothing", "none", (w) => w.local("a"), []],
    [
      "an unmarked zone that holds only what the sync does not own",
      "none",
      (w) => {
        w.local("a");
        w.stored(".env", "SECRET=1");
        w.stored(".git/config");
      },
      [],
    ],
    [
      "an unmarked zone that holds a file the sync would remove",
      "none",
      (w) => {
        w.local("a");
        w.stored("stale");
      },
      ["unmarked-zone-with-files"],
    ],
    [
      "an unmarked zone that holds a file the sync would write over",
      "none",
      (w) => {
        w.local("a", "new");
        w.stored("a", "old");
      },
      ["unmarked-zone-with-files"],
    ],
    [
      "an unmarked zone that holds exactly the local files",
      "none",
      (w) => {
        w.local("a");
        w.stored("a");
      },
      ["unmarked-zone-with-files"],
    ],
    [
      "the zone of this script, with files to upload and to remove",
      "ours",
      (w) => {
        w.local("a");
        w.stored("stale");
      },
      [],
    ],
    [
      "the zone of this script, an empty directory and stored files",
      "ours",
      (w) => {
        w.stored("a");
        w.stored("b");
      },
      ["removes-everything"],
    ],
    [
      "the zone of this script, nothing to upload, one removal beside files that stay",
      "ours",
      (w) => {
        w.local("a");
        w.stored("a");
        w.stored("stale");
      },
      [],
    ],
    [
      "the zone of this script, nothing to do",
      "ours",
      (w) => {
        w.local("a");
        w.stored("a");
      },
      [],
    ],
    [
      "an unmarked zone and an empty directory: both reasons, in their order",
      "none",
      (w) => w.stored("a"),
      ["unmarked-zone-with-files", "removes-everything"],
    ],
  ];

  for (const [what, marked, setup, consent] of rows) {
    effectTest(`${what}: ${JSON.stringify(consent)}`, () =>
      Effect.gen(function* () {
        const w = world(marked === "none" ? { marked } : {});
        setup(w);
        expect((yield* w.plan()).consent).toEqual(consent);
      }),
    );
  }
});

describe("carryOutSync: consent", () => {
  /** An unmarked zone with a file to remove and one to upload: a plan that asks. */
  const asking = () => {
    const w = world({ marked: "none" });
    w.local("index.html");
    w.stored("stale.txt");
    return w;
  };

  effectTest(
    "a plan that asks, not consented: SyncNotConsented with the plan's reasons, and nothing is sent",
    () =>
      Effect.gen(function* () {
        const w = asking();
        const planned = yield* w.plan();
        const sent = w.memory.requests.length;
        expect(yield* Effect.flip(carryOut(w, planned, false))).toEqual(
          new SyncNotConsented({ reasons: ["unmarked-zone-with-files"] }),
        );
        // No marker, no upload, no removal.
        expect(w.memory.requests.length).toBe(sent);
        expect(w.marker()).toEqual(Option.none());
        expect(w.held()).toEqual(["stale.txt"]);
      }),
  );

  effectTest(
    "a plan that removes everything, not consented: nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const name of TWENTY) w.stored(name);
        const planned = yield* w.plan();
        const sent = w.memory.requests.length;
        expect(yield* Effect.flip(carryOut(w, planned, false))).toEqual(
          new SyncNotConsented({ reasons: ["removes-everything"] }),
        );
        expect(w.memory.requests.length).toBe(sent);
        expect(w.held()).toEqual(TWENTY);
      }),
  );

  effectTest(
    "only true consents: a truthy value that is not true, past the types, sends nothing",
    () =>
      Effect.gen(function* () {
        const w = asking();
        const planned = yield* w.plan();
        const sent = w.memory.requests.length;
        // Read from JSON, as an answer that was never checked would arrive: the cast hides that it is a string.
        const answer = JSON.parse('"yes"') as boolean;
        const failure = yield* Effect.flip(
          Effect.provide(carryOutSync(planned, { consented: answer }), w.layer),
        );
        expect(failure._tag).toBe("SyncNotConsented");
        expect(w.memory.requests.length).toBe(sent);
      }),
  );

  effectTest("the control: the same plan, consented, is carried out", () =>
    Effect.gen(function* () {
      const w = asking();
      const planned = yield* w.plan();
      expect(yield* carryOut(w, planned, true)).toEqual({
        ...NOTHING,
        uploaded: paths("index.html"),
        removed: paths("stale.txt"),
      });
      expect(w.held()).toEqual(["index.html"]);
    }),
  );

  effectTest(
    "a plan that asks nothing is carried out with or without consent",
    () =>
      Effect.gen(function* () {
        for (const consented of [false, true]) {
          const w = world();
          w.local("index.html");
          w.stored("stale.txt");
          const planned = yield* w.plan();
          expect(planned.consent).toEqual([]);
          expect(yield* carryOut(w, planned, consented)).toEqual({
            ...NOTHING,
            uploaded: paths("index.html"),
            removed: paths("stale.txt"),
          });
        }
      }),
  );
});

describe("carryOutSync: the marker", () => {
  effectTest(
    "an unmarked zone is marked before the first upload, with the marker's bytes whole",
    () =>
      Effect.gen(function* () {
        const w = world({ marked: "none" });
        for (const name of TWENTY) w.local(name);
        const planned = yield* w.plan();
        expect(planned.standing).toBe("unmarked");
        const before = w.memory.requests.length;
        yield* carryOut(w, planned, false);
        const sent = w.memory.requests
          .slice(before)
          .map((request) => request.operation);
        expect(sent[0]).toBe("writeMarker");
        expect(sent.filter((operation) => operation === "writeMarker")).toEqual(
          ["writeMarker"],
        );
        expect(sent.indexOf("upload")).toBe(1);
        expect(w.marker()).toEqual(
          Option.some('{"version":1,"script":1001}\n'),
        );
      }),
  );

  effectTest(
    "the marker is there before any upload begins: an upload held open sees it",
    () =>
      Effect.gen(function* () {
        const w = world({ marked: "none" });
        w.local("index.html");
        const planned = yield* w.plan();
        const seen: Option.Option<string>[] = [];
        w.memory.hold = (request) =>
          Effect.sync(() => {
            if (request.operation === "upload") seen.push(w.marker());
          });
        yield* carryOut(w, planned, false);
        expect(seen).toEqual([Option.some('{"version":1,"script":1001}\n')]);
      }),
  );

  effectTest("a zone already marked for this script is not marked again", () =>
    Effect.gen(function* () {
      const w = world();
      w.local("index.html");
      yield* sync(w);
      expect(w.requestsOf("writeMarker")).toEqual([]);
    }),
  );

  effectTest(
    "an unmarked zone with nothing to upload or remove is marked all the same, and the next plan finds it ours",
    () =>
      Effect.gen(function* () {
        const w = world({ marked: "none" });
        const planned = yield* w.plan();
        expect(planned.consent).toEqual([]);
        expect(yield* carryOut(w, planned, false)).toEqual(NOTHING);
        expect(w.requestsOf("writeMarker")).toEqual([".bunny/assets.json"]);
        expect((yield* w.plan()).standing).toBe("ours");
        // And for another script the zone is now refused.
        expect(yield* Effect.flip(w.plan(OTHER))).toEqual(
          new ZoneMarkedForAnother({ zone: w.access.zone }),
        );
      }),
  );

  effectTest(
    "a marker's write that fails is SyncStopped with nothing accepted: no upload, no listing, no removal",
    () =>
      Effect.gen(function* () {
        const w = world({ marked: "none" });
        w.local("index.html");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const cause = new StorageRefused({ status: 500 });
        w.memory.faults.push({ operation: "writeMarker", failure: cause });
        const before = w.memory.requests.length;
        expect(yield* Effect.flip(carryOut(w, planned, true))).toEqual(
          new SyncStopped({ cause, accepted: [] }),
        );
        expect(
          w.memory.requests.slice(before).map((request) => request.operation),
        ).toEqual(["writeMarker"]);
        expect(w.held()).toEqual(["stale.txt"]);
        expect(w.marker()).toEqual(Option.none());
      }),
  );
});

describe("carryOutSync: the removals that were not tried", () => {
  effectTest(
    "after a failed upload every planned removal is in notTried, and after a sync that went through none is",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("a.txt");
        w.local("b.txt");
        w.stored("stale/one.txt");
        w.stored("stale/two.txt");
        const planned = yield* w.plan();
        w.memory.faults.push({
          operation: "upload",
          path: "a.txt",
          failure: new StorageRefused({ status: 500 }),
          times: 1,
        });
        const first = yield* carryOut(w, planned);
        expect(first.notTried).toEqual(paths("stale/one.txt", "stale/two.txt"));
        expect(first.removed).toEqual([]);
        expect(w.requestsOf("remove")).toEqual([]);
        // The control: planned again and carried out with no fault, they are removed and none is left untried.
        const second = yield* sync(w);
        expect(second.notTried).toEqual([]);
        expect(second.removed).toEqual(paths("stale/one.txt", "stale/two.txt"));
      }),
  );

  effectTest(
    "a removal that was tried and failed is in failedRemovals, not in notTried",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("a.txt");
        w.stored("stale.txt");
        const planned = yield* w.plan();
        const refused = new StorageRefused({ status: 500 });
        w.memory.faults.push({ operation: "remove", failure: refused });
        const outcome = yield* carryOut(w, planned);
        expect(outcome.notTried).toEqual([]);
        expect(outcome.failedRemovals).toEqual([
          { path: path("stale.txt"), failure: refused },
        ]);
      }),
  );
});

describe("a planned sync, printed", () => {
  effectTest(
    "holds the zone's password nowhere a printer reaches, where the password itself, revealed, is found",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.local("new.txt");
        const planned = yield* w.plan();
        const password = Redacted.value(w.access.password);
        // The control: the search finds the password where it is in the clear.
        expect(Bun.inspect({ password }).includes(password)).toBe(true);
        for (const printed of [
          Bun.inspect(planned),
          Bun.inspect(planned, { depth: 50 }),
          JSON.stringify(planned),
          String(planned),
        ]) {
          expect(printed.includes(password)).toBe(false);
        }
      }),
  );
});

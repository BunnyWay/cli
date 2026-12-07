import { describe, expect, test } from "bun:test";
import { runEffect } from "@bunny.net/effect-kit/testing";
import {
  carryOutPullZone,
  createPullZone,
  HostnameId,
  PullZoneId,
  PullZonePlan,
  PullZones,
  pullZoneNameFrom,
  pullZonePlan,
  ruleScriptFrom,
  storageOriginIdFrom,
} from "@bunny.net/scripting/pullzone";
import {
  accessTo,
  type ConsentReason,
  carryOutSync,
  createStorageZone,
  LocalAssets,
  markedScriptFrom,
  planZoneSync,
  regionCodeFrom,
  StorageZones,
  StoredAssets,
  storageZoneIdFrom,
  ZoneMarker,
  zoneNameFrom,
} from "@bunny.net/scripting/storage";
import {
  assetsDirectoryForTest,
  type FakeStorageState,
  MemoryAssetTree,
  memoryLocalAssets,
  memoryPullZonesPort,
  memoryStorageZones,
  memoryStore,
  memoryStoredAssets,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Either, Layer, Option } from "effect";
import {
  type AssetsPlan,
  assetsPlan,
  isEmptyPlan,
  type PullZoneToCreate,
  type Question,
  questionLines,
} from "./assets-plan.ts";

/**
 * The plan of a deploy with assets joins values and compares nothing, so
 * its test is a table of literals: what goes in, and what is asked, in
 * which order and in which words. The last test carries a plan out on
 * in-memory ports and plans again: what a deploy leaves plans to nothing.
 */

const SCRIPT = Option.getOrThrow(ruleScriptFrom(1001, "my-script"));
const OTHER = Option.getOrThrow(ruleScriptFrom(1002, "another")).id;
const STORAGE_ID = Option.getOrThrow(storageZoneIdFrom(77));
const ORIGIN = Option.getOrThrow(storageOriginIdFrom(77));
const ZONE = Either.getOrThrow(zoneNameFrom("sz-1a2b3c4d-my-script"));
const pullZoneNamed = (text: string) =>
  Option.getOrThrow(pullZoneNameFrom(text));

/** An edge rule as the API states one that runs a script: what the in-memory port reads a zone's rules from. */
const rule = (
  kind: "404" | "POST",
  script: { readonly id: number; readonly name: string },
  guid: number,
) => ({
  Guid: `00000000-0000-4000-8000-${String(guid).padStart(12, "0")}`,
  ActionType: 21,
  ActionParameter1: String(script.id),
  ActionParameter2: script.name,
  Triggers: [
    {
      Type: kind === "404" ? 8 : 9,
      PatternMatches: [kind],
      PatternMatchingType: 0,
    },
  ],
  ExtraActions: [{ ActionType: 24 }],
  TriggerMatchingType: 0,
  Description: "",
  Enabled: true,
});
const OURS = [rule("404", SCRIPT, 1), rule("POST", SCRIPT, 2)];
const THEIRS = { id: OTHER, name: "another" };

interface Stated {
  /** Whether the zone serves from the storage zone of these tests. */
  readonly elsewhere?: boolean;
  readonly rules?: ReadonlyArray<ReturnType<typeof rule>>;
}

/** A pull zone as the in-memory port holds one, in a store of its own. */
const storeWith = (id: number, name: string, stated: Stated) => {
  const store = memoryStore(seededAccount());
  const zoneId = PullZoneId.make(id);
  store.zones = new Map([
    [
      zoneId,
      [
        {
          id: HostnameId.make(id + 1),
          name: `${name}.b-cdn.test`,
          system: true,
          managed: false,
          certified: true,
          certificateStated: true,
          forceSsl: false,
          provision: "managed" as const,
          key: "ecdsa" as const,
        },
      ],
    ],
  ]);
  store.zoneSettings = new Map([
    [
      zoneId,
      {
        name,
        originType: stated.elsewhere === true ? 0 : 2,
        storageZoneId: stated.elsewhere === true ? undefined : STORAGE_ID,
        rules: stated.rules ?? OURS,
      },
    ],
  ]);
  return store;
};

/** The plan of a pull zone read for the script through the in-memory port: made the one way one is made. */
const planned = (
  id: number,
  name: string,
  stated: Stated = {},
  storage: Option.Option<typeof ORIGIN> = Option.some(ORIGIN),
) =>
  Either.getOrThrow(
    pullZonePlan(
      Effect.runSync(
        memoryPullZonesPort(storeWith(id, name, stated), {
          zones: new Map(),
        }).zones.byId(PullZoneId.make(id), SCRIPT),
      ),
      storage,
    ),
  );

const USE = { kind: "use", id: STORAGE_ID, name: ZONE } as const;
const CREATE = { kind: "create", name: ZONE } as const;
const sync = (
  uploads: number,
  removals: number,
  consent: ReadonlyArray<ConsentReason> = [],
) => Option.some({ uploads, removals, consent });

describe("assetsPlan: what is asked, from what each part already carries", () => {
  const settled = planned(4242, "my-script");
  const elsewhere = planned(4243, "blog", { elsewhere: true });
  const taken = planned(4244, "shop", {
    rules: [rule("404", THEIRS, 3), rule("POST", SCRIPT, 2)],
  });
  const both = planned(4245, "docs", {
    elsewhere: true,
    rules: [rule("404", THEIRS, 4), rule("POST", THEIRS, 5)],
  });
  const fresh = { kind: "create", name: pullZoneNamed("my-script") } as const;

  const rows: ReadonlyArray<
    readonly [string, Parameters<typeof assetsPlan>[0], ReadonlyArray<Question>]
  > = [
    [
      "everything in place: nothing is asked",
      { storageZone: USE, pullZones: [settled], sync: sync(0, 0) },
      [],
    ],
    [
      "files to upload and to remove beside files that stay: an ordinary deploy, nothing is asked",
      { storageZone: USE, pullZones: [settled], sync: sync(3, 2) },
      [],
    ],
    [
      "a first deploy: the storage zone and the pull zone are created",
      { storageZone: CREATE, pullZones: [fresh], sync: Option.none() },
      [
        { asks: "creates-storage-zone", name: ZONE },
        { asks: "creates-pull-zone", name: fresh.name },
      ],
    ],
    [
      "a storage zone that is not marked and holds files",
      {
        storageZone: USE,
        pullZones: [settled],
        sync: sync(12, 3, ["unmarked-zone-with-files"]),
      },
      [{ asks: "syncs-unmarked-zone", name: ZONE, uploads: 12, removals: 3 }],
    ],
    [
      "a sync that uploads nothing and removes everything",
      {
        storageZone: USE,
        pullZones: [settled],
        sync: sync(0, 5, ["removes-everything"]),
      },
      [{ asks: "removes-everything", name: ZONE, removals: 5 }],
    ],
    [
      "both reasons of a sync, in the order the sync gives them",
      {
        storageZone: USE,
        pullZones: [settled],
        sync: sync(0, 5, ["unmarked-zone-with-files", "removes-everything"]),
      },
      [
        { asks: "syncs-unmarked-zone", name: ZONE, uploads: 0, removals: 5 },
        { asks: "removes-everything", name: ZONE, removals: 5 },
      ],
    ],
    [
      "a pull zone to create beside a sync that is asked about: the zone to create first, then the sync's reason",
      {
        storageZone: USE,
        pullZones: [fresh],
        sync: sync(1, 1, ["unmarked-zone-with-files"]),
      },
      [
        { asks: "creates-pull-zone", name: fresh.name },
        { asks: "syncs-unmarked-zone", name: ZONE, uploads: 1, removals: 1 },
      ],
    ],
    [
      "a zone of another origin is repointed, under its id and the API's name",
      { storageZone: USE, pullZones: [elsewhere], sync: sync(0, 0) },
      [
        {
          asks: "repoints",
          id: PullZoneId.make(4243),
          name: pullZoneNamed("blog"),
          storageZone: ZONE,
        },
      ],
    ],
    [
      "a rule that runs another script is taken over, with both scripts named",
      { storageZone: USE, pullZones: [taken], sync: sync(0, 0) },
      [
        {
          asks: "replaces-rule",
          id: PullZoneId.make(4244),
          name: pullZoneNamed("shop"),
          kind: "404",
          script: SCRIPT.id,
          otherScript: OTHER,
        },
      ],
    ],
    [
      "everything at once: the zones to create, the sync, every origin replaced, then every rule taken over, each kind in the file's order",
      {
        storageZone: CREATE,
        pullZones: [both, fresh, elsewhere, taken, settled],
        sync: Option.none(),
      },
      [
        { asks: "creates-storage-zone", name: ZONE },
        { asks: "creates-pull-zone", name: fresh.name },
        {
          asks: "repoints",
          id: PullZoneId.make(4245),
          name: pullZoneNamed("docs"),
          storageZone: ZONE,
        },
        {
          asks: "repoints",
          id: PullZoneId.make(4243),
          name: pullZoneNamed("blog"),
          storageZone: ZONE,
        },
        {
          asks: "replaces-rule",
          id: PullZoneId.make(4245),
          name: pullZoneNamed("docs"),
          kind: "404",
          script: SCRIPT.id,
          otherScript: OTHER,
        },
        {
          asks: "replaces-rule",
          id: PullZoneId.make(4245),
          name: pullZoneNamed("docs"),
          kind: "POST",
          script: SCRIPT.id,
          otherScript: OTHER,
        },
        {
          asks: "replaces-rule",
          id: PullZoneId.make(4244),
          name: pullZoneNamed("shop"),
          kind: "404",
          script: SCRIPT.id,
          otherScript: OTHER,
        },
      ],
    ],
  ];

  test.each(rows)("%s", (_, given, questions) => {
    const plan = assetsPlan(given);
    expect(plan.questions).toEqual(questions);
    // What went in is what comes out: nothing is planned again here.
    expect(plan.storageZone).toBe(given.storageZone);
    expect(plan.pullZones).toBe(given.pullZones);
    expect(plan.sync).toBe(given.sync);
  });

  test("a zone planned before its storage zone exists is repointed whatever it serves from, so it is asked about once and not planned again", () => {
    const plan = assetsPlan({
      storageZone: CREATE,
      pullZones: [planned(4242, "my-script", {}, Option.none())],
      sync: Option.none(),
    });
    expect(plan.questions.map((question) => question.asks)).toEqual([
      "creates-storage-zone",
      "repoints",
    ]);
  });
});

describe("isEmptyPlan", () => {
  const settled = planned(4242, "my-script");
  const rows: ReadonlyArray<
    readonly [string, Parameters<typeof assetsPlan>[0], boolean]
  > = [
    [
      "the zone is there, every pull zone serves from it with its rules, nothing goes up or away",
      { storageZone: USE, pullZones: [settled, settled], sync: sync(0, 0) },
      true,
    ],
    [
      "a file to upload",
      { storageZone: USE, pullZones: [settled], sync: sync(1, 0) },
      false,
    ],
    [
      "a file to remove",
      { storageZone: USE, pullZones: [settled], sync: sync(0, 1) },
      false,
    ],
    [
      "a storage zone to create",
      { storageZone: CREATE, pullZones: [settled], sync: Option.none() },
      false,
    ],
    [
      "a pull zone to create",
      {
        storageZone: USE,
        pullZones: [{ kind: "create", name: pullZoneNamed("x") }],
        sync: sync(0, 0),
      },
      false,
    ],
    [
      "a pull zone to repoint",
      {
        storageZone: USE,
        pullZones: [planned(4243, "blog", { elsewhere: true })],
        sync: sync(0, 0),
      },
      false,
    ],
    [
      "a rule to add, which asks nothing",
      {
        storageZone: USE,
        pullZones: [planned(4243, "blog", { rules: [] })],
        sync: sync(0, 0),
      },
      false,
    ],
    [
      "a sync that could not be planned",
      { storageZone: USE, pullZones: [settled], sync: Option.none() },
      false,
    ],
    [
      "nothing to upload or remove in a zone that is not marked and holds files: the marker would be written, and that is asked",
      {
        storageZone: USE,
        pullZones: [settled],
        sync: sync(0, 0, ["unmarked-zone-with-files"]),
      },
      false,
    ],
  ];
  test.each(rows)("%s", (_, given, empty) => {
    expect(isEmptyPlan(assetsPlan(given))).toBe(empty);
  });
});

describe("questionLines: the lines a person reads, word for word", () => {
  const questions: ReadonlyArray<Question> = [
    { asks: "creates-storage-zone", name: ZONE },
    { asks: "creates-pull-zone", name: pullZoneNamed("my-script") },
    { asks: "syncs-unmarked-zone", name: ZONE, uploads: 12, removals: 3 },
    { asks: "removes-everything", name: ZONE, removals: 5 },
    {
      asks: "repoints",
      id: PullZoneId.make(4242),
      name: pullZoneNamed("blog"),
      storageZone: ZONE,
    },
    {
      asks: "replaces-rule",
      id: PullZoneId.make(4242),
      name: pullZoneNamed("blog"),
      kind: "404",
      script: SCRIPT.id,
      otherScript: OTHER,
    },
    {
      asks: "replaces-rule",
      id: PullZoneId.make(4242),
      name: pullZoneNamed("blog"),
      kind: "POST",
      script: SCRIPT.id,
      otherScript: OTHER,
    },
  ];

  test("each question has its line, under the line that names the configuration file", () => {
    expect(questionLines(questions, "../bunny.jsonc")).toEqual([
      "This deploy, from ../bunny.jsonc:",
      '  creates storage zone "sz-1a2b3c4d-my-script"',
      '  creates pull zone "my-script" and writes its id to ../bunny.jsonc',
      '  syncs storage zone "sz-1a2b3c4d-my-script", which is not marked for this script: 12 to upload, 3 to remove',
      '  removes all 5 files of storage zone "sz-1a2b3c4d-my-script" and uploads none',
      '  makes pull zone 4242 ("blog") serve from storage zone "sz-1a2b3c4d-my-script", replacing its origin',
      '  makes the 404 rule of pull zone 4242 ("blog") run script 1001 where it runs script 1002',
      '  makes the POST rule of pull zone 4242 ("blog") run script 1001 where it runs script 1002',
    ]);
  });

  test("a zone with one file: the line says the 1 file, not all 1 files", () => {
    expect(
      questionLines(
        [{ asks: "removes-everything", name: ZONE, removals: 1 }],
        "bunny.jsonc",
      ),
    ).toEqual([
      "This deploy, from bunny.jsonc:",
      '  removes the 1 file of storage zone "sz-1a2b3c4d-my-script" and uploads none',
    ]);
  });

  test("nothing asked: nothing is printed, the first line included", () => {
    expect(questionLines([], "bunny.jsonc")).toEqual([]);
  });

  test("a name the API answered is printed through the printer: quoted, cut, and with nothing that is not shown", () => {
    const hostile = pullZoneNamed(`zone\u{202e}\n${"x".repeat(100)}`);
    const [, line = ""] = questionLines(
      [
        {
          asks: "repoints",
          id: PullZoneId.make(1),
          name: hostile,
          storageZone: ZONE,
        },
      ],
      "bunny.jsonc",
    );
    expect(line).toContain("\\u{202e}");
    expect(line).toContain("\\n");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(200);
  });
});

describe("applied to its own result, a plan is empty", () => {
  const MARKED = Option.getOrThrow(markedScriptFrom(1001));
  const REGION = Option.getOrThrow(regionCodeFrom("DE"));

  /** What a deploy reads, as a plan: the storage zone by its name, each pull zone by its id or to create, and the sync when the zone is there. */
  const read = (
    name: typeof ZONE,
    zones: ReadonlyArray<PullZoneId | ReturnType<typeof pullZoneNamed>>,
  ) =>
    Effect.gen(function* () {
      const storageZones = yield* StorageZones;
      const pullZones = yield* PullZones;
      const found = yield* storageZones.byName(name);
      const origin = Option.flatMap(found, (held) =>
        storageOriginIdFrom(held.id),
      );
      const plans: Array<PullZonePlan | PullZoneToCreate> = [];
      for (const wanted of zones) {
        plans.push(
          typeof wanted === "number"
            ? yield* Effect.flatMap(pullZones.byId(wanted, SCRIPT), (held) =>
                pullZonePlan(held, origin),
              )
            : { kind: "create", name: wanted },
        );
      }
      const syncs = yield* Effect.transposeMapOption(found, (held) =>
        planZoneSync(
          accessTo(held),
          assetsDirectoryForTest("/project", "public"),
          MARKED,
        ),
      );
      return {
        found,
        syncs,
        plan: assetsPlan({
          storageZone: Option.match(found, {
            onNone: () => ({ kind: "create", name }) as const,
            onSome: (held) =>
              ({ kind: "use", id: held.id, name: held.name }) as const,
          }),
          pullZones: plans,
          sync: Option.map(syncs, (one) => ({
            uploads: one.plan.upload.length,
            removals: one.plan.remove.length,
            consent: one.consent,
          })),
        }),
      };
    });

  /** Carries a plan out with the contexts' own use cases, in a deploy's order, and answers the ids of the pull zones it then has. */
  const carryOut = (plan: AssetsPlan) =>
    Effect.gen(function* () {
      const held = yield* plan.storageZone.kind === "create"
        ? createStorageZone(plan.storageZone.name, REGION)
        : Effect.flatMap(StorageZones, (zones) =>
            zones.byId(
              plan.storageZone.kind === "use"
                ? plan.storageZone.id
                : STORAGE_ID,
            ),
          );
      const origin = Option.getOrThrow(storageOriginIdFrom(held.id));
      const synced = yield* planZoneSync(
        accessTo(held),
        assetsDirectoryForTest("/project", "public"),
        MARKED,
      );
      yield* carryOutSync(synced, { consented: true });
      return yield* Effect.forEach(
        plan.pullZones,
        (wanted) =>
          Effect.gen(function* () {
            const zonePlan = PullZonePlan.is(wanted)
              ? wanted
              : yield* Effect.flatMap(
                  createPullZone(wanted.name, origin, SCRIPT),
                  (made) => pullZonePlan(made, Option.some(origin)),
                );
            const done = yield* carryOutPullZone(zonePlan, origin, {
              consented: true,
            });
            return done.id;
          }),
        { concurrency: 1 },
      );
    });

  test("a first deploy that creates both zones and takes over a zone of another script: planned again over the same account and directory, it does nothing and asks nothing", async () => {
    const storage: FakeStorageState = {
      zones: new Map(),
      unsupportedRegions: new Set(),
    };
    // A zone that exists already, serving from elsewhere, with a rule that runs another script.
    const existing = PullZoneId.make(4242);
    const store = storeWith(4242, "blog", {
      elsewhere: true,
      rules: [rule("404", THEIRS, 10)],
    });
    const tree = new MemoryAssetTree();
    tree.plantFile("/project/public/index.html", "<h1>hello</h1>\n");
    tree.plantFile("/project/public/css/site.css", "body {}\n");
    const stored = memoryStoredAssets(storage);
    const layer = Layer.mergeAll(
      Layer.succeed(StorageZones, memoryStorageZones(storage).zones),
      Layer.succeed(StoredAssets, stored.assets),
      Layer.succeed(ZoneMarker, stored.marker),
      Layer.succeed(LocalAssets, memoryLocalAssets(tree)),
      Layer.succeed(PullZones, memoryPullZonesPort(store, storage).zones),
    );
    await runEffect(
      Effect.gen(function* () {
        const first = yield* read(ZONE, [existing, pullZoneNamed("my-script")]);
        expect(isEmptyPlan(first.plan)).toBe(false);
        expect(first.plan.questions.map((question) => question.asks)).toEqual([
          "creates-storage-zone",
          "creates-pull-zone",
          "repoints",
          "replaces-rule",
        ]);
        const ids = yield* carryOut(first.plan);

        const second = yield* read(ZONE, ids);
        expect(second.plan.questions).toEqual([]);
        expect(isEmptyPlan(second.plan)).toBe(true);
        // And carried out again, it changes nothing: every file is unchanged.
        const sync = Option.getOrThrow(second.syncs);
        expect(sync.standing).toBe("ours");
        expect(sync.plan.unchanged.length).toBe(2);
      }).pipe(Effect.provide(layer), Effect.orDie),
    );
  });
});

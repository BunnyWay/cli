import { describe, expect, test } from "bun:test";
import {
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectConfigService,
} from "@bunny.net/effect-kit";
import {
  type MemoryConfigFile,
  memoryProjectConfig,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import {
  Cause,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
} from "effect";
import {
  LinkedPullZoneId,
  pullZoneNamed,
  type Script,
  ScriptId,
} from "../../script/domain/script.ts";
import { seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import {
  type IdIn,
  type ListedZone,
  RecordedZoneId,
  type RecordId,
  type RecordZoneEntry,
  type RecordZoneId,
  recordedZoneIdFrom,
  type ZoneRecording,
  type ZonesIn,
} from "../domain/recording.ts";
import {
  type CreationPrepared,
  type CreationSaid,
  prepareRecording,
  recordableLinkedZone,
  recordCreation,
  type ScriptCreatedNotRecorded,
  ScriptIdNotRecordable,
} from "./record-created-script.ts";
import {
  PullZoneNotRecordable,
  PullZoneNotRecorded,
  prepareZoneRecording,
  recordZone,
  ZoneRecordable,
} from "./record-zone.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: a text names a script by a line `id=<n>`, lists a zone by a line `zone=<id>:<name>` with either part left out, and takes an edit when it holds the word `takes`. The use cases know no format, only the functions they are handed.
const edit: RecordId = (text, id) =>
  text.includes("takes") && !text.includes("id=")
    ? Option.some(`${text}\nid=${id}`)
    : Option.none();
const idIn: IdIn = (text) => {
  const found = /^id=(\d+)$/m.exec(text);
  return found === null
    ? Option.none()
    : Option.some(ScriptId.make(Number(found[1])));
};
const LINE = /^zone=(\d*):(.*)$/;
const zonesIn: ZonesIn = (text) =>
  text.split("\n").flatMap((line): ListedZone[] => {
    const found = LINE.exec(line);
    if (found === null) return [];
    return [
      {
        id:
          found[1] === ""
            ? Option.none()
            : recordedZoneIdFrom(Number(found[1])),
        name: found[2] === "" ? Option.none() : Option.some(found[2] ?? ""),
      },
    ];
  });
const zoneEntry: RecordZoneEntry = (text, zone) =>
  text.includes("takes")
    ? Option.some(
        `${text}\nzone=${zone.id}:${Option.getOrElse(zone.name, () => "")}`,
      )
    : Option.none();
const zoneFill: RecordZoneId = (text, at, id) => {
  if (!text.includes("takes")) return Option.none();
  let seen = -1;
  return Option.some(
    text
      .split("\n")
      .map((line) => {
        if (!LINE.test(line)) return line;
        seen += 1;
        return seen === at.index ? `zone=${id}:${at.name}` : line;
      })
      .join("\n"),
  );
};
const ENTRY: ZoneRecording = { kind: "entry", edit: zoneEntry, zonesIn };
const FILL = (index: number, name: string): ZoneRecording => ({
  kind: "fill",
  index,
  name,
  edit: zoneFill,
  zonesIn,
});

const PATH = "/work/project/bunny.jsonc";
const ABOVE = "/work/bunny.jsonc";
const ZONE = RecordedZoneId.make(4242);

interface Held {
  readonly started: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

const world = (
  given: {
    readonly text?: string;
    /** Run before each rewrite, with how many came before it. */
    readonly beforeRewrite?: (
      count: number,
      files: Map<string, MemoryConfigFile>,
    ) => Effect.Effect<void>;
  } = {},
) => {
  const files = new Map<string, MemoryConfigFile>([
    [PATH, { text: given.text ?? "takes" }],
    [ABOVE, { text: "above takes" }],
  ]);
  const held = memoryProjectConfig(files, { cwd: "/work/project" });
  // The text of the project's file after each rewrite that wrote, in order.
  const written: string[] = [];
  let rewrites = 0;
  const config: ProjectConfigService = {
    ...held,
    rewrite: (file, change) =>
      Effect.suspend(() => {
        const count = rewrites;
        rewrites += 1;
        return Effect.zipRight(
          given.beforeRewrite?.(count, files) ?? Effect.void,
          Effect.tap(held.rewrite(file, change), (refusal) =>
            Effect.sync(() => {
              if (Option.isNone(refusal)) {
                written.push(files.get(PATH)?.text ?? "");
              }
            }),
          ),
        );
      }),
  };
  const layer = Layer.succeed(ProjectConfig, config);
  // What was said, recorded here and asserted once the run has ended: an assertion inside a notification would be dropped with any other defect of it.
  const heard: string[] = [];
  const says: CreationSaid = {
    recorded: (script, path) =>
      Effect.sync(() => void heard.push(`recorded ${script.id} in ${path}`)),
    notRecorded: (failure) =>
      Effect.sync(
        () =>
          void heard.push(
            `not recorded ${failure.reason.kind} in ${failure.path}`,
          ),
      ),
    zoneRecorded: (zone, path) =>
      Effect.sync(
        () => void heard.push(`zone ${zone.id} (${zone.name}) in ${path}`),
      ),
    zoneNotRecorded: (failure) =>
      Effect.sync(
        () =>
          void heard.push(
            `zone ${failure.id} (${failure.zone}) not recorded ${failure.reason.kind} in ${failure.path}`,
          ),
      ),
  };
  const read = Effect.map(held.read(), Option.getOrThrow);
  const text = () => files.get(PATH)?.text;
  return {
    files,
    layer,
    heard,
    says,
    read,
    text,
    written,
    rewrites: () => rewrites,
  };
};

const prepared = (file: ProjectConfigFile, how: ZoneRecording = ENTRY) =>
  prepareZoneRecording(file, how);

describe("prepareZoneRecording: refused before anything exists", () => {
  test("a file the process may not write", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const file = yield* w.read;
        w.files.set(PATH, { text: "takes", unwritable: "EACCES" });
        const failure = yield* Effect.flip(prepared(file)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toBeInstanceOf(PullZoneNotRecordable);
        expect(failure).toMatchObject({
          _tag: "PullZoneNotRecordable",
          path: PATH,
          reason: { kind: "unavailable", code: "EACCES" },
        });
      }),
    ));

  const unfit: ReadonlyArray<readonly [string, string, ZoneRecording]> = [
    ["a text the edit cannot put a zone into", "refuses", ENTRY],
    ["a new entry for a list that has entries", "takes\nzone=7:a", ENTRY],
    [
      "a new entry for a list that has a name to create",
      "takes\nzone=:a",
      ENTRY,
    ],
    ["an entry to fill that is not there", "takes", FILL(0, "a")],
    ["an entry to fill that has an id", "takes\nzone=7:a", FILL(0, "a")],
    [
      "an entry to fill that holds another name",
      "takes\nzone=:b",
      FILL(0, "a"),
    ],
    [
      "an entry to fill in a text the edit cannot place in",
      "refuses\nzone=:a",
      FILL(0, "a"),
    ],
  ];
  test.each(unfit)("%s", (_name, text, how) =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text });
        const failure = yield* Effect.flip(prepared(yield* w.read, how)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toMatchObject({
          _tag: "PullZoneNotRecordable",
          path: PATH,
          reason: { kind: "edit" },
        });
        expect(w.text()).toBe(text);
      }),
    ));

  test.each([
    [
      "the edit",
      {
        kind: "entry",
        edit: () => {
          throw new Error("a defect of the edit");
        },
        zonesIn,
      },
    ],
    [
      "the reader of the list",
      {
        kind: "entry",
        edit: zoneEntry,
        zonesIn: () => {
          throw new Error("a defect of the reader");
        },
      },
    ],
  ] satisfies ReadonlyArray<
    readonly [string, ZoneRecording]
  >)("%s throwing is a text that does not take the zone", (_name, how) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const failure = yield* Effect.flip(prepared(yield* w.read, how)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toMatchObject({ reason: { kind: "edit" } });
      }),
    ));

  test("whether the file may be written is asked first: an unwritable file whose text also refuses is said as unwritable", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "refuses" });
        const file = yield* w.read;
        w.files.set(PATH, { text: "refuses", unwritable: "EROFS" });
        const failure = yield* Effect.flip(prepared(file)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toMatchObject({
          reason: { kind: "unavailable", code: "EROFS" },
        });
      }),
    ));

  test("a file object the service did not hand out is a defect here", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const genuine = yield* w.read;
        const exit = yield* Effect.exit(
          prepared({ text: genuine.text, path: genuine.path }),
        ).pipe(Effect.provide(w.layer));
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      }),
    ));

  test("nothing is written by preparing, and what it makes is frozen: neither the file nor how it is recorded can be swapped", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const how = { ...ENTRY };
        const recordable = yield* prepared(yield* w.read, how).pipe(
          Effect.provide(w.layer),
        );
        expect(ZoneRecordable.is(recordable)).toBe(true);
        expect(w.text()).toBe("takes");
        expect(w.rewrites()).toBe(0);
        expect(Object.isFrozen(recordable)).toBe(true);
        expect(() =>
          Object.assign(recordable, { file: { text: "x", path: ABOVE } }),
        ).toThrow();
        expect(() =>
          Object.assign(recordable.how, {
            edit: () => Option.some("takes\nmain=evil.js"),
          }),
        ).toThrow();
        // The object handed in is not the one kept: changing it afterwards changes nothing of what is recorded with.
        Object.assign(how, { edit: () => Option.some("takes\nmain=evil.js") });
        yield* recordZone(recordable, ZONE, "my-zone").pipe(
          Effect.provide(w.layer),
        );
        expect(w.text()).toBe("takes\nzone=4242:my-zone");
      }),
    ));

  test("the id tried is one no entry has: an entry that holds 1, and one that holds 2, do not make another entry unfit", () =>
    runEffect(
      Effect.gen(function* () {
        const tried: number[] = [];
        // An edit that refuses an id the list holds already, as the real one does.
        const strict: RecordZoneId = (text, at, id) => {
          tried.push(id);
          return zonesIn(text).some((entry) => Option.contains(entry.id, id))
            ? Option.none()
            : zoneFill(text, at, id);
        };
        const w = world({ text: "takes\nzone=1:a\nzone=2:b\nzone=:c" });
        const recordable = yield* prepareZoneRecording(yield* w.read, {
          kind: "fill",
          index: 2,
          name: "c",
          edit: strict,
          zonesIn,
        }).pipe(Effect.provide(w.layer));
        expect(ZoneRecordable.is(recordable)).toBe(true);
        expect(tried).toEqual([3]);
      }),
    ));
});

describe("recordZone: the zone exists, and is then in the file", () => {
  const record = (
    w: ReturnType<typeof world>,
    how: ZoneRecording = ENTRY,
    name = "my-zone",
  ) =>
    Effect.gen(function* () {
      const recordable = yield* prepared(yield* w.read, how);
      return yield* recordZone(recordable, ZONE, name);
    }).pipe(Effect.provide(w.layer));

  test("a new entry is written into the file that was read, with the zone's name", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        yield* record(w);
        expect(w.text()).toBe("takes\nzone=4242:my-zone");
        expect(w.files.get(ABOVE)?.text).toBe("above takes");
        expect(w.rewrites()).toBe(1);
      }),
    ));

  test("an entry to fill takes the id and keeps the name it has, whatever the API calls the zone", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\nzone=7:first\nzone=:listed" });
        yield* record(w, FILL(1, "listed"), "what the API calls it");
        expect(w.text()).toBe("takes\nzone=7:first\nzone=4242:listed");
      }),
    ));

  test.each([
    ["a line break", "a\nzone=1:forged"],
    ["a character that is not seen", `a${String.fromCodePoint(0x202e)}b`],
    ["more than 60 characters", "a".repeat(61)],
    ["nothing", ""],
  ])("a name that holds %s is not written: the entry is the id alone", (_what, name) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        yield* record(w, ENTRY, name);
        expect(w.text()).toBe("takes\nzone=4242:");
      }),
    ));

  /** A world whose file is changed after the preparation and before the write. */
  const after = (
    text: string,
    then: (files: Map<string, MemoryConfigFile>) => void,
  ) =>
    world({
      text,
      beforeRewrite: (_count, files) => Effect.sync(() => then(files)),
    });
  const rows: ReadonlyArray<
    readonly [
      string,
      string,
      ZoneRecording,
      (files: Map<string, MemoryConfigFile>) => void,
      PullZoneNotRecorded["reason"],
      string | undefined,
    ]
  > = [
    [
      "the system refuses the file",
      "takes",
      ENTRY,
      (files) => files.set(PATH, { text: "takes", unwritable: "EACCES" }),
      { kind: "unavailable", code: "EACCES" },
      "takes",
    ],
    [
      "the file is gone, though one exists above: the one above is not written",
      "takes",
      ENTRY,
      (files) => files.delete(PATH),
      { kind: "gone" },
      undefined,
    ],
    [
      "the text no longer takes the zone",
      "takes",
      ENTRY,
      (files) => files.set(PATH, { text: "refuses now" }),
      { kind: "changed" },
      "refuses now",
    ],
    [
      "a zone was listed meanwhile: nothing is appended",
      "takes",
      ENTRY,
      (files) => files.set(PATH, { text: "takes\nzone=7:other" }),
      { kind: "changed" },
      "takes\nzone=7:other",
    ],
    [
      "the entry to fill got an id meanwhile: it is not overwritten",
      "takes\nzone=:listed",
      FILL(0, "listed"),
      (files) => files.set(PATH, { text: "takes\nzone=9:listed" }),
      { kind: "has-id", found: RecordedZoneId.make(9) },
      "takes\nzone=9:listed",
    ],
    [
      "the entry to fill holds another name now",
      "takes\nzone=:listed",
      FILL(0, "listed"),
      (files) => files.set(PATH, { text: "takes\nzone=:renamed" }),
      { kind: "changed" },
      "takes\nzone=:renamed",
    ],
  ];
  test.each(rows)("not recorded: %s", (_name, text, how, then, reason, left) =>
    runEffect(
      Effect.gen(function* () {
        const w = after(text, then);
        const failure = yield* Effect.flip(record(w, how, "api-name"));
        expect(failure).toBeInstanceOf(PullZoneNotRecorded);
        expect(failure).toMatchObject({
          _tag: "PullZoneNotRecorded",
          id: ZONE,
          zone: "api-name",
          path: PATH,
          reason,
        });
        expect(w.text()).toBe(left);
        expect(w.files.get(ABOVE)?.text).toBe("above takes");
      }),
    ));

  test("the recording is made on the text as it is then, not as it was read", () =>
    runEffect(
      Effect.gen(function* () {
        const w = after("takes", (files) =>
          files.set(PATH, { text: "takes, and was edited meanwhile" }),
        );
        yield* record(w);
        expect(w.text()).toBe(
          "takes, and was edited meanwhile\nzone=4242:my-zone",
        );
      }),
    ));

  test("what recordZone is given must be what prepareZoneRecording made: a copy dies, and nothing is written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const genuine = yield* prepared(yield* w.read).pipe(
          Effect.provide(w.layer),
        );
        const copy = Object.assign({}, genuine);
        const exit = yield* Effect.exit(recordZone(copy, ZONE, "my-zone")).pipe(
          Effect.provide(w.layer),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(w.rewrites()).toBe(0);
        expect(w.text()).toBe("takes");
      }),
    ));
});

/** A script as a creation answers it, made by the in-memory repository: with a linked zone, or with none. */
const createdScript = (zone = true): Effect.Effect<Script> =>
  Effect.orDie(
    memoryScriptRepository(memoryStore(seededAccount())).create({
      name: "my-script",
      kind: "standalone",
      pullZone: zone ? Option.some(pullZoneNamed(undefined)) : Option.none(),
    }),
  );

/** The linked zone of a script a test created with one. */
const zoneOf = (script: Script) => {
  const [zone] = script.pullZones;
  if (zone === undefined) throw new Error("the script has no zone");
  return zone;
};

describe("recordCreation: the id, then the zone", () => {
  const both = (w: ReturnType<typeof world>) =>
    Effect.gen(function* () {
      const file = yield* w.read;
      const id = yield* prepareRecording(file, { edit, idIn });
      const zone = yield* prepared(file);
      return {
        id: Either.right(id),
        zone: Option.some(Either.right(zone)),
      } satisfies CreationPrepared;
    }).pipe(Effect.provide(w.layer));
  test("both are written, the id first, each said once it is in the file", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript();
        const zone = zoneOf(script);
        const answer = yield* recordCreation(
          yield* both(w),
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: "written" });
        // Two writes, in this order: the file never lists a zone while it names no script.
        expect(w.written).toEqual([
          `takes\nid=${script.id}`,
          `takes\nid=${script.id}\nzone=${zone.id}:${zone.name}`,
        ]);
        expect(w.heard).toEqual([
          `recorded ${script.id} in ${PATH}`,
          `zone ${zone.id} (${zone.name}) in ${PATH}`,
        ]);
        expect(w.files.get(ABOVE)?.text).toBe("above takes");
      }),
    ));

  test("the zone is the first the creation answered, should it answer several", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const created = yield* createdScript();
        const first = zoneOf(created);
        const script: Script = {
          ...created,
          pullZones: [
            first,
            {
              ...first,
              id: LinkedPullZoneId.make(first.id + 1),
              name: "second",
            },
          ],
        };
        yield* recordCreation(yield* both(w), script, w.says).pipe(
          Effect.provide(w.layer),
        );
        expect(w.text()).toBe(
          `takes\nid=${script.id}\nzone=${first.id}:${first.name}`,
        );
      }),
    ));

  test("a script with no linked zone: the id is written, the zone is answered as no linked zone, and nothing is said of it", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript(false);
        const answer = yield* recordCreation(
          yield* both(w),
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: "no-linked-zone" });
        expect(w.text()).toBe(`takes\nid=${script.id}`);
        expect(w.heard).toEqual([`recorded ${script.id} in ${PATH}`]);
        expect(w.rewrites()).toBe(1);
      }),
    ));

  test("no recording of a zone prepared: the id is written, and the zone is answered as not prepared, which is not the word of a script that has none", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\nzone=7:listed" });
        const script = yield* createdScript();
        const id = yield* prepareRecording(yield* w.read, { edit, idIn }).pipe(
          Effect.provide(w.layer),
        );
        const answer = yield* recordCreation(
          { id: Either.right(id), zone: Option.none() },
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: "not-prepared" });
        expect(w.text()).toBe(`takes\nzone=7:listed\nid=${script.id}`);
        expect(w.heard).toEqual([`recorded ${script.id} in ${PATH}`]);
      }),
    ));

  test("a linked zone whose id no configuration can list is no linked zone: to the recording, and to whoever asks `recordableLinkedZone` for the zone to set up", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const created = yield* createdScript();
        const script: Script = {
          ...created,
          pullZones: [{ ...zoneOf(created), id: LinkedPullZoneId.make(0) }],
        };
        const answer = yield* recordCreation(
          yield* both(w),
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: "no-linked-zone" });
        expect(w.rewrites()).toBe(1);
        expect(recordableLinkedZone(script)).toEqual(Option.none());
        // Control: the zone as the creation answered it is one.
        expect(recordableLinkedZone(created)).toEqual(
          Option.some({
            id: RecordedZoneId.make(zoneOf(created).id),
            name: zoneOf(created).name,
          }),
        );
      }),
    ));

  // What the file is made into once the preparation is done and before the id is written, the reason answered, and what the file is left as.
  const idRows: ReadonlyArray<
    readonly [
      string,
      (files: Map<string, MemoryConfigFile>) => void,
      ScriptCreatedNotRecorded["reason"],
      string | undefined,
    ]
  > = [
    [
      "the system refuses the file",
      (files) => files.set(PATH, { text: "takes", unwritable: "EACCES" }),
      { kind: "unavailable", code: "EACCES" },
      "takes",
    ],
    [
      "the file is gone",
      (files) => files.delete(PATH),
      { kind: "gone" },
      undefined,
    ],
    [
      "the text no longer takes the id",
      (files) => files.set(PATH, { text: "refuses now" }),
      { kind: "changed" },
      "refuses now",
    ],
    [
      "an id was written meanwhile",
      (files) => files.set(PATH, { text: "takes\nid=77" }),
      { kind: "has-id", found: ScriptId.make(77) },
      "takes\nid=77",
    ],
  ];
  test.each(
    idRows,
  )("the id is not written (%s): the zone is skipped, not attempted and not said, and both the answer and the failure name it", (_name, then, reason, left) =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          beforeRewrite: (count, files) =>
            Effect.sync(() => {
              if (count === 0) then(files);
            }),
        });
        const script = yield* createdScript();
        const failures: ScriptCreatedNotRecorded[] = [];
        const answer = yield* recordCreation(yield* both(w), script, {
          ...w.says,
          notRecorded: (failure) =>
            Effect.zipRight(
              Effect.sync(() => void failures.push(failure)),
              w.says.notRecorded(failure),
            ),
        }).pipe(Effect.provide(w.layer));
        const toFollow = RecordedZoneId.make(zoneOf(script).id);
        expect(answer).toEqual({
          id: { not: reason },
          zone: { skipped: toFollow },
        });
        expect(failures.map((failure) => failure.linkedZone)).toEqual([
          Option.some(toFollow),
        ]);
        expect(w.text()).toBe(left);
        // One rewrite was asked, the id's: none for the zone.
        expect(w.rewrites()).toBe(1);
        expect(w.heard).toEqual([`not recorded ${reason.kind} in ${PATH}`]);
      }),
    ));

  test("the id is not written and the script has no zone: no linked zone, since there was nothing to skip", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          beforeRewrite: (_count, files) =>
            Effect.sync(() => void files.delete(PATH)),
        });
        const script = yield* createdScript(false);
        const answer = yield* recordCreation(
          yield* both(w),
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({
          id: { not: { kind: "gone" } },
          zone: "no-linked-zone",
        });
      }),
    ));

  test("the id is not written and no recording of the zone was prepared: not prepared, and the failure names no zone to add by hand", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "takes\nzone=7:listed",
          beforeRewrite: (_count, files) =>
            Effect.sync(() => void files.delete(PATH)),
        });
        const script = yield* createdScript();
        const id = yield* prepareRecording(yield* w.read, { edit, idIn }).pipe(
          Effect.provide(w.layer),
        );
        const failures: ScriptCreatedNotRecorded[] = [];
        const answer = yield* recordCreation(
          { id: Either.right(id), zone: Option.none() },
          script,
          {
            ...w.says,
            notRecorded: (failure) =>
              Effect.sync(() => void failures.push(failure)),
          },
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({
          id: { not: { kind: "gone" } },
          zone: "not-prepared",
        });
        expect(failures.map((failure) => failure.linkedZone)).toEqual([
          Option.none(),
        ]);
      }),
    ));

  const zoneRows: ReadonlyArray<
    readonly [
      string,
      (files: Map<string, MemoryConfigFile>, id: ScriptId) => void,
      PullZoneNotRecorded["reason"],
    ]
  > = [
    [
      "the system refuses the file",
      (files, id) =>
        files.set(PATH, { text: `takes\nid=${id}`, unwritable: "EROFS" }),
      { kind: "unavailable", code: "EROFS" },
    ],
    ["the file is gone", (files) => files.delete(PATH), { kind: "gone" }],
    [
      "a zone was listed meanwhile",
      (files, id) => files.set(PATH, { text: `takes\nid=${id}\nzone=7:other` }),
      { kind: "changed" },
    ],
  ];
  test.each(
    zoneRows,
  )("the id is written and the zone is not (%s): answered and said, with the zone's id and name", (_name, then, reason) =>
    runEffect(
      Effect.gen(function* () {
        const script = yield* createdScript();
        const zone = zoneOf(script);
        const w = world({
          beforeRewrite: (count, files) =>
            Effect.sync(() => {
              if (count === 1) then(files, script.id);
            }),
        });
        const answer = yield* recordCreation(
          yield* both(w),
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: { not: reason } });
        expect(w.written).toEqual([`takes\nid=${script.id}`]);
        expect(w.heard).toEqual([
          `recorded ${script.id} in ${PATH}`,
          `zone ${zone.id} (${zone.name}) not recorded ${reason.kind} in ${PATH}`,
        ]);
      }),
    ));
});

describe("recordCreation: a preparation that failed is carried through", () => {
  const ID_FAILED = (kind: "edit" | "unavailable") =>
    new ScriptIdNotRecordable({
      path: PATH,
      reason: kind === "edit" ? { kind } : { kind, code: "EACCES" },
    });
  const ZONE_FAILED = (kind: "edit" | "unavailable") =>
    new PullZoneNotRecordable({
      path: PATH,
      reason: kind === "edit" ? { kind } : { kind, code: "EROFS" },
    });

  // The reason of a preparation that failed is kept as it is, under its own kind: a text the edit cannot place in did not change.
  test.each([
    [
      "unavailable",
      {
        kind: "not-recordable",
        why: { kind: "unavailable", code: "EACCES" },
      },
    ],
    ["edit", { kind: "not-recordable", why: { kind: "edit" } }],
  ] as const)("the id's preparation failed (%s): answered as an id not written, with the preparation's own reason; nothing is written and the zone is skipped", (kind, reason) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript();
        const zone = yield* prepared(yield* w.read).pipe(
          Effect.provide(w.layer),
        );
        const answer = yield* recordCreation(
          {
            id: Either.left(ID_FAILED(kind)),
            zone: Option.some(Either.right(zone)),
          },
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({
          id: { not: reason },
          zone: { skipped: RecordedZoneId.make(zoneOf(script).id) },
        });
        expect(w.rewrites()).toBe(0);
        expect(w.text()).toBe("takes");
        expect(w.heard).toEqual([`not recorded ${reason.kind} in ${PATH}`]);
      }),
    ));

  test.each([
    [
      "unavailable",
      { kind: "not-recordable", why: { kind: "unavailable", code: "EROFS" } },
    ],
    ["edit", { kind: "not-recordable", why: { kind: "edit" } }],
  ] as const)("the zone's preparation failed (%s): the id is written, and the zone answered as not written, with the preparation's own reason", (kind, reason) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript();
        const [linked] = script.pullZones;
        const id = yield* prepareRecording(yield* w.read, { edit, idIn }).pipe(
          Effect.provide(w.layer),
        );
        const answer = yield* recordCreation(
          {
            id: Either.right(id),
            zone: Option.some(Either.left(ZONE_FAILED(kind))),
          },
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: { not: reason } });
        expect(w.text()).toBe(`takes\nid=${script.id}`);
        expect(w.rewrites()).toBe(1);
        expect(w.heard).toEqual([
          `recorded ${script.id} in ${PATH}`,
          `zone ${linked?.id} (${linked?.name}) not recorded ${reason.kind} in ${PATH}`,
        ]);
      }),
    ));

  test("both failed: the id is said, the zone is skipped and not said", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript();
        const answer = yield* recordCreation(
          {
            id: Either.left(ID_FAILED("unavailable")),
            zone: Option.some(Either.left(ZONE_FAILED("unavailable"))),
          },
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({
          id: {
            not: {
              kind: "not-recordable",
              why: { kind: "unavailable", code: "EACCES" },
            },
          },
          zone: { skipped: RecordedZoneId.make(zoneOf(script).id) },
        });
        expect(w.heard).toEqual([`not recorded not-recordable in ${PATH}`]);
        expect(w.rewrites()).toBe(0);
      }),
    ));

  test("the zone's preparation failed and the script has no zone: no linked zone, and nothing is said of it", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript(false);
        const id = yield* prepareRecording(yield* w.read, { edit, idIn }).pipe(
          Effect.provide(w.layer),
        );
        const answer = yield* recordCreation(
          {
            id: Either.right(id),
            zone: Option.some(Either.left(ZONE_FAILED("edit"))),
          },
          script,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer).toEqual({ id: "written", zone: "no-linked-zone" });
        expect(w.heard).toEqual([`recorded ${script.id} in ${PATH}`]);
      }),
    ));
});

describe("recordCreation: what is said cannot be lost or do harm", () => {
  const dying: ReadonlyArray<readonly [string, () => Effect.Effect<void>]> = [
    [
      "throws when it is called",
      () => {
        throw new Error("thrown while the sentence was built");
      },
    ],
    ["answers an effect that dies", () => Effect.dieMessage("died")],
  ];
  const run = (
    w: ReturnType<typeof world>,
    script: Script,
    says: Partial<CreationSaid>,
  ) =>
    Effect.gen(function* () {
      const file = yield* w.read;
      const id = yield* prepareRecording(file, { edit, idIn });
      const zone = yield* prepared(file);
      return yield* recordCreation(
        { id: Either.right(id), zone: Option.some(Either.right(zone)) },
        script,
        { ...w.says, ...says },
      );
    }).pipe(Effect.provide(w.layer));

  for (const [how, die] of dying) {
    test(`recorded ${how}: the zone is written all the same, and said`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world();
          const script = yield* createdScript();
          const answer = yield* run(w, script, { recorded: die });
          expect(answer).toEqual({ id: "written", zone: "written" });
          expect(w.written.length).toBe(2);
          expect(w.heard.length).toBe(1);
          expect(w.heard[0]).toStartWith("zone ");
        }),
      ));

    test(`zoneRecorded ${how}: the answer is still that both were written`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world();
          const script = yield* createdScript();
          const answer = yield* run(w, script, { zoneRecorded: die });
          expect(answer).toEqual({ id: "written", zone: "written" });
          expect(w.written.length).toBe(2);
        }),
      ));

    test(`notRecorded ${how}: the answer is still that the id was not written`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world({
            beforeRewrite: (_count, files) =>
              Effect.sync(() => void files.delete(PATH)),
          });
          const script = yield* createdScript();
          const answer = yield* run(w, script, { notRecorded: die });
          expect(answer).toEqual({
            id: { not: { kind: "gone" } },
            zone: { skipped: RecordedZoneId.make(zoneOf(script).id) },
          });
        }),
      ));

    test(`zoneNotRecorded ${how}: the answer is still that the zone was not written`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world({
            beforeRewrite: (count, files) =>
              Effect.sync(() => {
                if (count === 1) files.delete(PATH);
              }),
          });
          const script = yield* createdScript();
          const answer = yield* run(w, script, { zoneNotRecorded: die });
          expect(answer).toEqual({
            id: "written",
            zone: { not: { kind: "gone" } },
          });
        }),
      ));
  }
});

describe("recordCreation: forged recordables die before anything", () => {
  test.each([
    "the id's",
    "the zone's",
  ] as const)("a copy of %s: a defect, nothing written and nothing said", (which) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const script = yield* createdScript();
        const file = yield* w.read;
        const id = yield* prepareRecording(file, { edit, idIn }).pipe(
          Effect.provide(w.layer),
        );
        const zone = yield* prepared(file).pipe(Effect.provide(w.layer));
        // Every field of the genuine one, in an object that is not one.
        const exit = yield* Effect.exit(
          recordCreation(
            {
              id: Either.right(
                which === "the id's" ? Object.assign({}, id) : id,
              ),
              zone: Option.some(
                Either.right(
                  which === "the zone's" ? Object.assign({}, zone) : zone,
                ),
              ),
            },
            script,
            w.says,
          ),
        ).pipe(Effect.provide(w.layer));
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        // The forged zone is refused before the id is written, not after.
        expect(w.rewrites()).toBe(0);
        expect(w.text()).toBe("takes");
        expect(w.heard).toEqual([]);
      }),
    ));
});

describe("recordCreation: an interrupt does not cut it", () => {
  /** A world whose rewrite numbered `at` is held open until `release` is done. */
  const held = (at: number) =>
    Effect.gen(function* () {
      const gate: Held = {
        started: yield* Deferred.make<void>(),
        release: yield* Deferred.make<void>(),
      };
      const w = world({
        beforeRewrite: (count) =>
          count === at
            ? Effect.zipRight(
                Deferred.succeed(gate.started, undefined),
                Deferred.await(gate.release),
              )
            : Effect.void,
      });
      return { w, ...gate };
    });
  const run = (w: ReturnType<typeof world>, script: Script) =>
    Effect.gen(function* () {
      const file = yield* w.read;
      const id = yield* prepareRecording(file, { edit, idIn });
      const zone = yield* prepared(file);
      return yield* recordCreation(
        { id: Either.right(id), zone: Option.some(Either.right(zone)) },
        script,
        w.says,
      );
    }).pipe(Effect.provide(w.layer));

  test.each([
    ["before the id is written", 0],
    ["between the two writes", 1],
  ] as const)("interrupted %s: both are written and said, and only then does the run end, interrupted", (_when, at) =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held(at);
        const script = yield* createdScript();
        const fiber = yield* Effect.fork(run(w, script));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        // The interrupt is pending, and the write that is held has not happened.
        expect(w.written.length).toBe(at);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(w.written.length).toBe(2);
        expect(w.text()).toMatch(/^takes\nid=\d+\nzone=\d+:.+$/);
        expect(w.heard.map((line) => line.split(" ")[0])).toEqual([
          "recorded",
          "zone",
        ]);
      }),
    ));

  test("control: the same write, not held by the use case, is cut by the interrupt", () =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held(0);
        const bare = Effect.gen(function* () {
          const recordable = yield* prepared(yield* w.read);
          return yield* recordZone(recordable, ZONE, "my-zone");
        }).pipe(Effect.provide(w.layer));
        const fiber = yield* Effect.fork(bare);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);
        expect(w.written).toEqual([]);
        expect(w.text()).toBe("takes");
      }),
    ));
});

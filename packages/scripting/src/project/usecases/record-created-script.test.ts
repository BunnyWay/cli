import { describe, expect, test } from "bun:test";
import { ProjectConfig, type ProjectConfigFile } from "@bunny.net/effect-kit";
import {
  ApiRejected,
  ApiUnreachable,
  NotLoggedIn,
} from "@bunny.net/effect-kit/api";
import {
  type MemoryConfigFile,
  memoryProjectConfig,
  recordingProgress,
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
  type NewScript,
  type Script,
  ScriptCreationUnread,
  ScriptId,
} from "../../script/domain/script.ts";
import {
  ScriptRepository,
  type ScriptRepositoryService,
} from "../../script/ports/script-repository.ts";
import { seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { configuredNameFrom } from "../domain/deploy-target.ts";
import type {
  IdIn,
  ListedZone,
  RecordId,
  RecordZoneEntry,
  ZoneRecording,
  ZonesIn,
} from "../domain/recording.ts";
import { recordedZoneIdFrom } from "../domain/recording.ts";
import {
  createRecorded,
  prepareRecording,
  Recordable,
  type RecordedZone,
  type RecordingSaid,
  ScriptCreatedNotRecorded,
} from "./record-created-script.ts";
import {
  PullZoneNotRecordable,
  type PullZoneNotRecorded,
  prepareZoneRecording,
} from "./record-zone.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: a text names a script by a line `id=<n>`, and takes one when it holds the word `takes`. The use case knows no format, only the two functions it is handed.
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

const PATH = "/work/project/bunny.jsonc";
const ABOVE = "/work/bunny.jsonc";
const NAME = Either.getOrThrow(configuredNameFrom("my-script"));

interface World {
  /** The text of the project's file. */
  readonly text?: string;
  /** What the repository's `create` does in place of creating; it is handed the real one. */
  readonly create?: (
    real: ScriptRepositoryService["create"],
  ) => ScriptRepositoryService["create"];
}

const world = (given: World = {}) => {
  const files = new Map<string, MemoryConfigFile>([
    [PATH, { text: given.text ?? "takes" }],
    [ABOVE, { text: "above takes" }],
  ]);
  const memory = memoryScriptRepository(memoryStore(seededAccount()));
  // How many scripts this run created, counted where one is really made.
  let createdCount = 0;
  const real: ScriptRepositoryService = {
    ...memory,
    create: (script) =>
      Effect.tap(memory.create(script), () =>
        Effect.sync(() => {
          createdCount += 1;
        }),
      ),
  };
  const asked: NewScript[] = [];
  const repository: ScriptRepositoryService = {
    ...real,
    create: (script) => {
      asked.push(script);
      return (given.create?.(real.create) ?? real.create)(script);
    },
  };
  const config = memoryProjectConfig(files, { cwd: "/work/project" });
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, repository),
    Layer.succeed(ProjectConfig, config),
  );
  // What was said, recorded here and asserted once the run has ended: an assertion inside a notification would be dropped with any other defect of it.
  const heard: string[] = [];
  const says: RecordingSaid = {
    creating: Effect.sync(() => void heard.push("creating")),
    created: (script) =>
      Effect.sync(() => void heard.push(`created ${script.id}`)),
    creationFailed: (failure) =>
      Effect.sync(() => void heard.push(`creation failed ${failure._tag}`)),
    recorded: (script, path) =>
      Effect.sync(() => void heard.push(`recorded ${script.id} in ${path}`)),
    notRecorded: (failure) =>
      Effect.sync(() => void heard.push(`not recorded ${failure.reason.kind}`)),
  };
  const read = Effect.map(config.read(), Option.getOrThrow);
  const scripts = Effect.sync(() => createdCount);
  return { files, layer, heard, says, read, scripts, asked, config };
};

const textAt = (files: Map<string, MemoryConfigFile>, path: string) =>
  files.get(path)?.text;

const prepared = (file: ProjectConfigFile) =>
  prepareRecording(file, { edit, idIn });

describe("prepareRecording: refused before anything exists", () => {
  test("a file the process may not write", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const file = yield* w.read;
        w.files.set(PATH, { text: "takes", unwritable: "EACCES" });
        const failure = yield* Effect.flip(prepared(file)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toMatchObject({
          _tag: "ScriptIdNotRecordable",
          path: PATH,
          reason: { kind: "unavailable", code: "EACCES" },
        });
      }),
    ));

  test("a text the edit cannot put an id into", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "refuses" });
        const failure = yield* Effect.flip(prepared(yield* w.read)).pipe(
          Effect.provide(w.layer),
        );
        expect(failure).toMatchObject({
          _tag: "ScriptIdNotRecordable",
          path: PATH,
          reason: { kind: "edit" },
        });
      }),
    ));

  test("an edit that throws is a text it cannot put an id into", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const failure = yield* Effect.flip(
          prepareRecording(yield* w.read, {
            edit: () => {
              throw new Error("a defect of the edit");
            },
            idIn,
          }),
        ).pipe(Effect.provide(w.layer));
        expect(failure).toMatchObject({ reason: { kind: "edit" } });
      }),
    ));

  test("whether the file may be written is asked first: an unwritable file whose text also refuses the edit is said as unwritable", () =>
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

  test("a file object the service did not hand out is a defect here, before a script could exist", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const genuine = yield* w.read;
        const exit = yield* Effect.exit(
          prepared({ text: genuine.text, path: genuine.path }),
        ).pipe(Effect.provide(w.layer));
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(yield* w.scripts).toBe(0);
      }),
    ));

  test("nothing is written and nothing created by preparing", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const recordable = yield* prepared(yield* w.read).pipe(
          Effect.provide(w.layer),
        );
        expect(Recordable.is(recordable)).toBe(true);
        expect(textAt(w.files, PATH)).toBe("takes");
        expect(yield* w.scripts).toBe(0);
        expect(w.asked).toEqual([]);
      }),
    ));
});

const record = (
  w: ReturnType<typeof world>,
  kind: "standalone" | "middleware" = "standalone",
) =>
  Effect.gen(function* () {
    const recordable = yield* prepared(yield* w.read);
    return yield* createRecorded(recordable, { name: NAME, kind }, w.says);
  }).pipe(Effect.provide(w.layer));

describe("createRecorded: the script is created, then its id is in the file", () => {
  test("the id is written into the file that was read, and what happened is said in order", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const made = yield* record(w);
        expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        expect(made.path).toBe(PATH);
        expect(textAt(w.files, ABOVE)).toBe("above takes");
        expect(yield* w.scripts).toBe(1);
        expect(w.heard).toEqual([
          "creating",
          `created ${made.script.id}`,
          `recorded ${made.script.id} in ${PATH}`,
        ]);
      }),
    ));

  test.each([
    "standalone",
    "middleware",
  ] as const)("a %s script is asked for, under the name given, with a pull zone the API names", (kind) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        yield* record(w, kind);
        expect(w.asked).toEqual([
          {
            name: "my-script",
            kind,
            pullZone: Option.some({ name: Option.none() }),
          },
        ]);
      }),
    ));

  test("nothing of the creation's answer reaches the file but the id", () =>
    runEffect(
      Effect.gen(function* () {
        const CANARY = "canary-7f3a";
        const w = world({
          create: (real) => (script) =>
            Effect.map(
              real(script),
              (created): Script => ({
                ...created,
                name: `${CANARY}-name`,
                pullZones: created.pullZones.map((zone) => ({
                  ...zone,
                  hostname: `${CANARY}.example`,
                })),
              }),
            ),
        });
        const made = yield* record(w);
        expect(made.script.name).toBe(`${CANARY}-name`);
        expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        expect(textAt(w.files, PATH)).not.toContain(CANARY);
      }),
    ));

  test("what createRecorded is given must be what prepareRecording made: a copy dies, and nothing is created", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const genuine = yield* prepared(yield* w.read).pipe(
          Effect.provide(w.layer),
        );
        // Every field of the genuine one, in an object that is not one.
        const copy = Object.assign({}, genuine);
        const exit = yield* Effect.exit(
          createRecorded(copy, { name: NAME, kind: "standalone" }, w.says),
        ).pipe(Effect.provide(w.layer));
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(yield* w.scripts).toBe(0);
        expect(w.heard).toEqual([]);
      }),
    ));
});

describe("a Recordable is what was found fit, and stays so", () => {
  test("nothing of it can be swapped once it is made: not the edit, not the file", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const recordable = yield* prepared(yield* w.read).pipe(
          Effect.provide(w.layer),
        );
        expect(Object.isFrozen(recordable)).toBe(true);
        // Each passes the compiler against `readonly`, and is refused.
        expect(() =>
          Object.assign(recordable, {
            edit: () => Option.some("takes\nmain=evil.js"),
          }),
        ).toThrow();
        expect(() =>
          Object.assign(recordable, { file: { text: "x", path: ABOVE } }),
        ).toThrow();
        const made = yield* createRecorded(
          recordable,
          { name: NAME, kind: "standalone" },
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        expect(textAt(w.files, ABOVE)).toBe("above takes");
      }),
    ));

  test("a text that names a script already is not fit, though the edit handed in would take it", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\nid=5" });
        const failure = yield* Effect.flip(
          prepareRecording(yield* w.read, {
            // An edit that does not look for an id itself.
            edit: (text, id) => Option.some(`${text}\nid=${id}`),
            idIn,
          }),
        ).pipe(Effect.provide(w.layer));
        expect(failure).toMatchObject({
          _tag: "ScriptIdNotRecordable",
          reason: { kind: "edit" },
        });
        expect(yield* w.scripts).toBe(0);
      }),
    ));

  test("the creation is run by the use case, once, whatever is shown while it runs", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        yield* Effect.gen(function* () {
          const recordable = yield* prepared(yield* w.read);
          return yield* createRecorded(
            recordable,
            { name: NAME, kind: "standalone" },
            // Shown twice over: the creation is not its to run.
            {
              ...w.says,
              creating: Effect.zipRight(w.says.creating, w.says.creating),
            },
          );
        }).pipe(Effect.provide(w.layer));
        expect(w.asked.length).toBe(1);
        expect(yield* w.scripts).toBe(1);
      }),
    ));
});

describe("createRecorded: the script exists and its id is not in the file", () => {
  /** Change the world once the script is created and before the recording: the creation is the moment after which the file is looked at again. */
  const after = (then: (files: Map<string, MemoryConfigFile>) => void) => {
    let files: Map<string, MemoryConfigFile> | undefined;
    const w = world({
      create: (real) => (script) =>
        Effect.tap(real(script), () =>
          Effect.sync(() => {
            if (files !== undefined) then(files);
          }),
        ),
    });
    files = w.files;
    return w;
  };
  const rows: ReadonlyArray<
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
      "the file is gone, though one exists above: the one above is not written",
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
      "an id was written meanwhile: it is not overwritten",
      (files) => files.set(PATH, { text: "takes\nid=77" }),
      { kind: "has-id", found: ScriptId.make(77) },
      "takes\nid=77",
    ],
  ];
  test.each(rows)("%s", (_name, then, reason, left) =>
    runEffect(
      Effect.gen(function* () {
        const w = after(then);
        const failure = yield* Effect.flip(record(w));
        expect(failure).toBeInstanceOf(ScriptCreatedNotRecorded);
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          name: "my-script",
          path: PATH,
          reason,
        });
        expect(yield* w.scripts).toBe(1);
        expect(textAt(w.files, PATH)).toBe(left);
        expect(textAt(w.files, ABOVE)).toBe("above takes");
        // The id was said when the creation answered, before the file was touched, and the failure was said too.
        expect(w.heard.slice(0, 2)).toEqual([
          "creating",
          `created ${"id" in failure ? failure.id : ""}`,
        ]);
        expect(w.heard[2]).toBe(`not recorded ${reason.kind}`);
        expect(w.heard.length).toBe(3);
      }),
    ));

  test("the recording is made on the text as it is after the creation, not as it was read", () =>
    runEffect(
      Effect.gen(function* () {
        const w = after((files) =>
          files.set(PATH, { text: "takes, and was edited meanwhile" }),
        );
        const made = yield* record(w);
        expect(textAt(w.files, PATH)).toBe(
          `takes, and was edited meanwhile\nid=${made.script.id}`,
        );
      }),
    ));

  test.each([
    [
      "the edit",
      {
        edit: ((text, id) => {
          if (id !== ScriptId.make(1)) throw new Error("a defect of the edit");
          return edit(text, id);
        }) satisfies RecordId,
        idIn,
      },
    ],
    [
      "the reader of an id",
      {
        edit,
        // Asked once before anything is created, and answers then; it is the asking after the creation that throws.
        idIn: (() => {
          let asked = 0;
          return (text: string) => {
            asked += 1;
            if (asked > 1) throw new Error("a defect of the reader");
            return idIn(text);
          };
        })() satisfies IdIn,
      },
    ],
  ])("%s throwing after the script exists is a text that does not take the id, never a defect", (_name, how) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const failure = yield* Effect.gen(function* () {
          const recordable = yield* prepareRecording(yield* w.read, how);
          return yield* Effect.flip(
            createRecorded(
              recordable,
              { name: NAME, kind: "standalone" },
              w.says,
            ),
          );
        }).pipe(Effect.provide(w.layer));
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          reason: { kind: "changed" },
        });
        expect(textAt(w.files, PATH)).toBe("takes");
      }),
    ));
});

describe("createRecorded: the creation fails", () => {
  const failures = [
    new NotLoggedIn(),
    new ApiRejected({ operation: "create", status: 400, message: "no" }),
    new ApiRejected({ operation: "create", status: 500, message: "no" }),
    new ApiUnreachable({ operation: "create", code: "ECONNRESET" }),
    new ScriptCreationUnread({ name: "my-script" }),
  ];
  test.each(
    failures.map((failure) => [failure._tag, failure] as const),
  )("%s goes on as it is, is handed to the notification, and nothing is written", (_tag, failure) =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ create: () => () => Effect.fail(failure) });
        const out = yield* Effect.flip(record(w));
        expect(out).toBe(failure);
        expect(w.heard).toEqual([
          "creating",
          `creation failed ${failure._tag}`,
        ]);
        expect(textAt(w.files, PATH)).toBe("takes");
      }),
    ));
});

describe("createRecorded: what is said cannot be lost or do harm", () => {
  const dying: ReadonlyArray<
    readonly [string, (effect: Effect.Effect<void>) => Effect.Effect<void>]
  > = [
    [
      "throws when it is called",
      () => {
        throw new Error("thrown while the sentence was built");
      },
    ],
    ["answers an effect that dies", () => Effect.dieMessage("died")],
  ];
  for (const [how, die] of dying) {
    test(`created ${how}: the id is written all the same`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world();
          const made = yield* Effect.gen(function* () {
            const recordable = yield* prepared(yield* w.read);
            return yield* createRecorded(
              recordable,
              { name: NAME, kind: "standalone" },
              { ...w.says, created: () => die(Effect.void) },
            );
          }).pipe(Effect.provide(w.layer));
          expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        }),
      ));

    test(`recorded ${how}: the run still succeeds`, () =>
      runEffect(
        Effect.gen(function* () {
          const w = world();
          const made = yield* Effect.gen(function* () {
            const recordable = yield* prepared(yield* w.read);
            return yield* createRecorded(
              recordable,
              { name: NAME, kind: "standalone" },
              { ...w.says, recorded: () => die(Effect.void) },
            );
          }).pipe(Effect.provide(w.layer));
          expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        }),
      ));

    test(`creationFailed ${how}: the creation's own failure is still the failure`, () =>
      runEffect(
        Effect.gen(function* () {
          const failure = new ApiUnreachable({ operation: "create" });
          const w = world({ create: () => () => Effect.fail(failure) });
          const out = yield* Effect.gen(function* () {
            const recordable = yield* prepared(yield* w.read);
            return yield* Effect.flip(
              createRecorded(
                recordable,
                { name: NAME, kind: "standalone" },
                { ...w.says, creationFailed: () => die(Effect.void) },
              ),
            );
          }).pipe(Effect.provide(w.layer));
          expect(out).toBe(failure);
        }),
      ));

    test(`notRecorded ${how}: the failure is still that the id was not recorded`, () =>
      runEffect(
        Effect.gen(function* () {
          let files: Map<string, MemoryConfigFile> | undefined;
          const w = world({
            create: (real) => (script) =>
              Effect.tap(real(script), () =>
                Effect.sync(() => void files?.delete(PATH)),
              ),
          });
          files = w.files;
          const out = yield* Effect.gen(function* () {
            const recordable = yield* prepared(yield* w.read);
            return yield* Effect.flip(
              createRecorded(
                recordable,
                { name: NAME, kind: "standalone" },
                { ...w.says, notRecorded: () => die(Effect.void) },
              ),
            );
          }).pipe(Effect.provide(w.layer));
          expect(out).toMatchObject({
            _tag: "ScriptCreatedNotRecorded",
            reason: { kind: "gone" },
          });
        }),
      ));
  }

  test("the step is over the creation alone: none is running when anything else is said", () =>
    runEffect(
      Effect.gen(function* () {
        const recording = recordingProgress();
        const running: Array<readonly [string, number]> = [];
        const w = world();
        const note = (what: string) =>
          Effect.sync(() => void running.push([what, recording.running()]));
        yield* Effect.gen(function* () {
          const recordable = yield* prepared(yield* w.read);
          return yield* createRecorded(
            recordable,
            { name: NAME, kind: "standalone" },
            {
              // Sampled once the step is shown: the creation runs after this, under it.
              creating: Effect.zipRight(
                recording.progress.start("creating"),
                note("inside the step"),
              ),
              created: () => note("created"),
              creationFailed: () => note("creationFailed"),
              recorded: () => note("recorded"),
              notRecorded: () => note("notRecorded"),
            },
          );
        }).pipe(Effect.provide(w.layer));
        expect(running).toEqual([
          // Control: the sampling does see a running step.
          ["inside the step", 1],
          ["created", 0],
          ["recorded", 0],
        ]);
      }),
    ));

  test("a creation that fails is said once its step is over, not inside it", () =>
    runEffect(
      Effect.gen(function* () {
        const recording = recordingProgress();
        const running: Array<readonly [string, number]> = [];
        const w = world({
          create: () => () =>
            Effect.fail(new ApiUnreachable({ operation: "create" })),
        });
        const note = (what: string) =>
          Effect.sync(() => void running.push([what, recording.running()]));
        yield* Effect.gen(function* () {
          const recordable = yield* prepared(yield* w.read);
          return yield* Effect.flip(
            createRecorded(
              recordable,
              { name: NAME, kind: "standalone" },
              {
                ...w.says,
                creating: Effect.zipRight(
                  recording.progress.start("creating"),
                  note("inside the step"),
                ),
                creationFailed: () => note("creationFailed"),
              },
            ),
          );
        }).pipe(Effect.provide(w.layer));
        expect(running).toEqual([
          ["inside the step", 1],
          ["creationFailed", 0],
        ]);
      }),
    ));
});

describe("createRecorded: an interrupt does not cut it", () => {
  /** A creation held open until `release` is done, so that an interrupt can be sent while it is under way. */
  const held = (then: World["create"]) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const w = world({
        create: (real) => (script) =>
          Effect.zipRight(
            Effect.zipRight(
              Deferred.succeed(started, undefined),
              Deferred.await(release),
            ),
            (then?.(real) ?? real)(script),
          ),
      });
      return { w, started, release };
    });

  test("interrupted while the creation is under way: the script is created, its id written and both said, and only then does the run end, interrupted", () =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held(undefined);
        const fiber = yield* Effect.fork(record(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        // The interrupt is pending and nothing has happened yet.
        expect(textAt(w.files, PATH)).toBe("takes");
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(yield* w.scripts).toBe(1);
        expect(textAt(w.files, PATH)).toMatch(/^takes\nid=\d+$/);
        expect(w.heard.map((line) => line.split(" ")[0])).toEqual([
          "creating",
          "created",
          "recorded",
        ]);
      }),
    ));

  test("interrupted, and the creation then fails: its failure is said before the run ends", () =>
    runEffect(
      Effect.gen(function* () {
        const failure = new ApiUnreachable({ operation: "create" });
        const { w, started, release } = yield* held(
          () => () => Effect.fail(failure),
        );
        const fiber = yield* Effect.fork(record(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(w.heard).toEqual(["creating", "creation failed ApiUnreachable"]);
      }),
    ));

  test("interrupted, and the write then fails: the id and that it was not written are both said", () =>
    runEffect(
      Effect.gen(function* () {
        let files: Map<string, MemoryConfigFile> | undefined;
        const { w, started, release } = yield* held(
          (real) => (script) =>
            Effect.tap(real(script), () =>
              Effect.sync(() => void files?.delete(PATH)),
            ),
        );
        files = w.files;
        const fiber = yield* Effect.fork(record(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(w.heard.map((line) => line.split(" ")[0])).toEqual([
          "creating",
          "created",
          "not",
        ]);
        expect(w.heard[2]).toBe("not recorded gone");
      }),
    ));

  test("control: the same creation, not held by the use case, would be cut by the interrupt", () =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held(undefined);
        const bare = Effect.flatMap(ScriptRepository, (repository) =>
          repository.create({
            name: "my-script",
            kind: "standalone",
            pullZone: Option.none(),
          }),
        ).pipe(Effect.provide(w.layer));
        const fiber = yield* Effect.fork(bare);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);
        expect(yield* w.scripts).toBe(0);
      }),
    ));
});

// Added with the zone of a created script: every row above is as it was, and passes no zone.
describe("createRecorded: the linked zone of the script it creates", () => {
  // The same kind of format as above, for a zone: a line `zone=<id>:<name>`.
  const zonesIn: ZonesIn = (text) =>
    text.split("\n").flatMap((line): ListedZone[] => {
      const found = /^zone=(\d*):(.*)$/.exec(line);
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
  const entry: RecordZoneEntry = (text, zone) =>
    text.includes("takes")
      ? Option.some(
          `${text}\nzone=${zone.id}:${Option.getOrElse(zone.name, () => "")}`,
        )
      : Option.none();
  const HOW: ZoneRecording = { kind: "entry", edit: entry, zonesIn };

  const zoneSays = (heard: string[]) => ({
    zoneRecorded: (zone: RecordedZone, path: string) =>
      Effect.sync(() => void heard.push(`zone ${zone.id} in ${path}`)),
    zoneNotRecorded: (failure: PullZoneNotRecorded) =>
      Effect.sync(
        () =>
          void heard.push(
            `zone ${failure.id} not recorded ${failure.reason.kind}`,
          ),
      ),
  });
  const recordBoth = (
    w: ReturnType<typeof world>,
    says: Partial<ReturnType<typeof zoneSays>> = {},
  ) =>
    Effect.gen(function* () {
      const file = yield* w.read;
      const recordable = yield* prepared(file);
      const zone = yield* prepareZoneRecording(file, HOW);
      return yield* createRecorded(
        recordable,
        { name: NAME, kind: "standalone" },
        w.says,
        { prepared: Either.right(zone), ...zoneSays(w.heard), ...says },
      );
    }).pipe(Effect.provide(w.layer));
  /** Change the world when the rewrite numbered `at` is asked: 0 is the id's, 1 the zone's. */
  const before = (
    at: number,
    then: (files: Map<string, MemoryConfigFile>) => void,
  ) => {
    const w = world();
    let rewrites = 0;
    const config: typeof w.config = {
      ...w.config,
      rewrite: (file, change) =>
        Effect.suspend(() => {
          if (rewrites === at) then(w.files);
          rewrites += 1;
          return w.config.rewrite(file, change);
        }),
    };
    return {
      ...w,
      layer: Layer.merge(w.layer, Layer.succeed(ProjectConfig, config)),
    };
  };

  test("with no zone handed in, the zone is answered as not prepared and the file holds the id alone", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const made = yield* record(w);
        expect(made.zone).toBe("not-prepared");
        expect(made.script.pullZones.length).toBe(1);
        expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
      }),
    ));

  test("the id is written, then the zone, and each is said once it is in the file", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const made = yield* recordBoth(w);
        const [zone] = made.script.pullZones;
        expect(made.zone).toBe("written");
        expect(made.path).toBe(PATH);
        expect(textAt(w.files, PATH)).toBe(
          `takes\nid=${made.script.id}\nzone=${zone?.id}:${zone?.name}`,
        );
        expect(textAt(w.files, ABOVE)).toBe("above takes");
        expect(yield* w.scripts).toBe(1);
        expect(w.heard).toEqual([
          "creating",
          `created ${made.script.id}`,
          `recorded ${made.script.id} in ${PATH}`,
          `zone ${zone?.id} in ${PATH}`,
        ]);
      }),
    ));

  test("the id is not written: the failure is the id's, and the zone is neither written nor said", () =>
    runEffect(
      Effect.gen(function* () {
        const w = before(0, (files) =>
          files.set(PATH, { text: "takes\nid=77" }),
        );
        const failure = yield* Effect.flip(recordBoth(w));
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          path: PATH,
          reason: { kind: "has-id", found: ScriptId.make(77) },
        });
        // The zone that was to follow the id is named by the failure: the use case's word, which no caller works out again.
        expect(
          failure._tag === "ScriptCreatedNotRecorded" &&
            Option.isSome(failure.linkedZone),
        ).toBe(true);
        expect(textAt(w.files, PATH)).toBe("takes\nid=77");
        expect(w.heard.map((line) => line.split(" ")[0])).toEqual([
          "creating",
          "created",
          "not",
        ]);
      }),
    ));

  test("the zone is not written: the creation succeeds all the same, and the zone's fate is its answer", () =>
    runEffect(
      Effect.gen(function* () {
        const w = before(1, (files) => {
          const text = files.get(PATH)?.text ?? "";
          files.set(PATH, { text: `${text}\nzone=7:listed meanwhile` });
        });
        const made = yield* recordBoth(w);
        const [zone] = made.script.pullZones;
        expect(made.zone).toEqual({ not: { kind: "changed" } });
        expect(textAt(w.files, PATH)).toBe(
          `takes\nid=${made.script.id}\nzone=7:listed meanwhile`,
        );
        expect(w.heard.slice(2)).toEqual([
          `recorded ${made.script.id} in ${PATH}`,
          `zone ${zone?.id} not recorded changed`,
        ]);
      }),
    ));

  test.each([
    ["a text the zone cannot be placed in", { kind: "edit" }],
    ["a file that may not be written", { kind: "unavailable", code: "EROFS" }],
  ] as const)("the zone's preparation had failed, %s: the failure is kept with its own reason, the script is created and its id written, and the zone is said as not written", (_name, reason) =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const made = yield* Effect.gen(function* () {
          const file = yield* w.read;
          return yield* createRecorded(
            yield* prepared(file),
            { name: NAME, kind: "standalone" },
            w.says,
            {
              prepared: Either.left(
                new PullZoneNotRecordable({ path: PATH, reason }),
              ),
              ...zoneSays(w.heard),
            },
          );
        }).pipe(Effect.provide(w.layer));
        const [zone] = made.script.pullZones;
        const not = { kind: "not-recordable", why: reason } as const;
        expect(made.zone).toEqual({ not });
        expect(yield* w.scripts).toBe(1);
        expect(textAt(w.files, PATH)).toBe(`takes\nid=${made.script.id}`);
        expect(w.heard).toEqual([
          "creating",
          `created ${made.script.id}`,
          `recorded ${made.script.id} in ${PATH}`,
          `zone ${zone?.id} not recorded ${not.kind}`,
        ]);
      }),
    ));

  test("nothing of the zone's answer reaches the file but its id and a name that can be read there", () =>
    runEffect(
      Effect.gen(function* () {
        const hidden = `zone${String.fromCodePoint(0x202e)}name`;
        const w = world({
          create: (real) => (script) =>
            Effect.map(
              real(script),
              (created): Script => ({
                ...created,
                pullZones: created.pullZones.map((zone) => ({
                  ...zone,
                  name: hidden,
                  hostname: "canary-7f3a.example",
                })),
              }),
            ),
        });
        const made = yield* recordBoth(w);
        const [zone] = made.script.pullZones;
        expect(made.zone).toBe("written");
        expect(textAt(w.files, PATH)).toBe(
          `takes\nid=${made.script.id}\nzone=${zone?.id}:`,
        );
      }),
    ));

  test("a zone recording that prepareZoneRecording did not make: a copy dies, and nothing is created", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const exit = yield* Effect.gen(function* () {
          const file = yield* w.read;
          const recordable = yield* prepared(file);
          const zone = yield* prepareZoneRecording(file, HOW);
          return yield* Effect.exit(
            createRecorded(
              recordable,
              { name: NAME, kind: "standalone" },
              w.says,
              {
                prepared: Either.right(Object.assign({}, zone)),
                ...zoneSays(w.heard),
              },
            ),
          );
        }).pipe(Effect.provide(w.layer));
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(yield* w.scripts).toBe(0);
        expect(w.heard).toEqual([]);
        expect(textAt(w.files, PATH)).toBe("takes");
      }),
    ));

  test("zoneRecorded dying changes nothing of the answer", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const made = yield* recordBoth(w, {
          zoneRecorded: () => Effect.dieMessage("died"),
        });
        expect(made.zone).toBe("written");
        expect(textAt(w.files, PATH)).toMatch(/^takes\nid=\d+\nzone=\d+:.+$/);
      }),
    ));

  test("zoneNotRecorded dying changes nothing of the answer", () =>
    runEffect(
      Effect.gen(function* () {
        const w = before(1, (files) => {
          const text = files.get(PATH)?.text ?? "";
          files.set(PATH, { text: `${text}\nzone=7:` });
        });
        const made = yield* recordBoth(w, {
          zoneNotRecorded: () => Effect.dieMessage("died"),
        });
        expect(made.zone).toEqual({ not: { kind: "changed" } });
        expect(textAt(w.files, PATH)).toBe(
          `takes\nid=${made.script.id}\nzone=7:`,
        );
      }),
    ));

  test("interrupted while the creation is under way: the script is created, its id and its zone are written and said, and only then does the run end, interrupted", () =>
    runEffect(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          create: (real) => (script) =>
            Effect.zipRight(
              Effect.zipRight(
                Deferred.succeed(started, undefined),
                Deferred.await(release),
              ),
              real(script),
            ),
        });
        const fiber = yield* Effect.fork(recordBoth(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        expect(textAt(w.files, PATH)).toBe("takes");
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(yield* w.scripts).toBe(1);
        expect(textAt(w.files, PATH)).toMatch(/^takes\nid=\d+\nzone=\d+:.+$/);
        expect(w.heard.map((line) => line.split(" ")[0])).toEqual([
          "creating",
          "created",
          "recorded",
          "zone",
        ]);
      }),
    ));
});

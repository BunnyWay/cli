import { describe, expect } from "bun:test";
import {
  PLAIN_FILE_LIMIT,
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
  type ProjectDirectoryService,
  ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigFile,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import { Deferred, Effect, Either, Exit, Fiber, Layer, Option } from "effect";
import {
  ScriptId,
  type ScriptKind,
  type ScriptSummary,
} from "../../script/domain/script.ts";
import { judgeText } from "../../testing/project-format.ts";
import { configuredNameFrom } from "../domain/deploy-target.ts";
import type {
  CreatedKeysIn,
  CreationWritten,
  RecordCreated,
} from "../domain/recording.ts";
import type {
  CreationJudge,
  CreationRecordHow,
} from "./record-created-here.ts";
import {
  type ExistingNotPrepared,
  type ExistingRecordable,
  type ExistingRecordPrepared,
  prepareExistingRecord,
  type RecordedExisting,
  type RecordedExistingSaid,
  recordExistingHere,
} from "./record-existing-here.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: the judge is the shared test format's (`[scripts]` is the section, `id=`, `name=`, `type=` its keys, `version=` the root's version, `broken` and `invalid` judge the text), and a text takes an edit unless it holds the line `no-room`. The use cases know no format, only the functions they are handed.
const lines = (text: string) => text.split("\n");
const keysIn: CreatedKeysIn = (text) => {
  const judged = judgeText(text);
  if (judged.kind !== "section") return Option.none();
  return Option.some({
    id: judged.id,
    name: lines(text).some((line) => line.startsWith("name=")),
    type: lines(text).some((line) => line.startsWith("type=")),
    zones: judged.listed.length,
  });
};
const keyLines = (written: CreationWritten): string[] => [
  `id=${written.id}`,
  ...Option.toArray(Option.map(written.name, (name) => `name=${name}`)),
  ...Option.toArray(Option.map(written.type, (type) => `type=${type}`)),
];
const edit: RecordCreated = (text, written) =>
  Option.match(text, {
    onNone: () =>
      Option.some(["new", "[scripts]", ...keyLines(written)].join("\n")),
    onSome: (held) =>
      lines(held).includes("no-room")
        ? Option.none()
        : Option.some(
            [
              held,
              ...(lines(held).includes("[scripts]") ? [] : ["[scripts]"]),
              ...keyLines(written),
            ].join("\n"),
          ),
  });

type Why = "broken" | "invalid" | "not-object" | `unreadable ${string}`;
const JUDGE: CreationJudge<Why> = {
  judge: judgeText,
  unreadable: (code) => `unreadable ${code}`,
};
const HOW: CreationRecordHow & CreationJudge<Why> = {
  edit,
  keysIn,
  ...JUDGE,
};

const ROOT = "/work/project";
const PATH = `${ROOT}/bunny.jsonc`;
const ABOVE = "/work/bunny.jsonc";
const LINK = `${ROOT}/.bunny/script.json`;
const ALPHA: ScriptSummary = {
  id: ScriptId.make(1001),
  name: "alpha-standalone",
  kind: "standalone",
};
const GAMMA = ScriptId.make(1003);
const DNS: ScriptSummary = {
  id: ScriptId.make(1004),
  name: "delta-dns",
  kind: "dns",
};
const scriptOf = (
  id: number,
  name: string,
  kind: ScriptKind = "standalone",
): ScriptSummary => ({ id: ScriptId.make(id), name, kind });

interface World {
  /** The working directory's file; none for a directory that has none. */
  readonly here?: MemoryConfigFile;
  /** The file above. */
  readonly above?: MemoryConfigFile;
  /** What is at `.bunny/script.json` here, as text. */
  readonly link?: string;
  readonly how?: Partial<CreationRecordHow>;
  readonly refusals?: MemoryDirectoryRefusals;
  /** The code the system refuses a new file in the working directory with. */
  readonly uncreatable?: string;
  /** Changes the file service, as a test needs it. */
  readonly config?: (held: ProjectConfigService) => ProjectConfigService;
  /** The file the run was given, absolute: the service is bound to it. */
  readonly bound?: string;
}

const world = (given: World = {}) => {
  const configs = new Map<string, MemoryConfigFile>();
  if (given.here !== undefined) configs.set(PATH, given.here);
  if (given.above !== undefined) configs.set(ABOVE, given.above);
  const files = new MemoryFiles(ROOT);
  if (given.link !== undefined) files.write(LINK, given.link, 0o600);
  const host = { uncreatable: given.uncreatable };
  const held = memoryProjectConfig(configs, {
    cwd: ROOT,
    uncreatable: () => host.uncreatable,
    ...(given.bound === undefined ? {} : { config: given.bound }),
  });
  // What was asked of the file's service, in order.
  const done: string[] = [];
  const noting =
    <Arguments extends ReadonlyArray<unknown>, A, E>(
      name: string,
      run: (...given: Arguments) => Effect.Effect<A, E>,
    ) =>
    (...given: Arguments): Effect.Effect<A, E> =>
      Effect.suspend(() => {
        done.push(name);
        return run(...given);
      });
  const noted: ProjectConfigService = {
    ...held,
    read: noting("read", held.read),
    readAbove: noting("readAbove", held.readAbove),
    writable: noting("writable", held.writable),
    creatableHere: noting("creatableHere", held.creatableHere),
    createHere: noting("createHere", held.createHere),
    creatableIn: noting("creatableIn", held.creatableIn),
    createIn: noting("createIn", held.createIn),
    rewrite: (file, change) =>
      Effect.suspend(() => {
        done.push("rewrite");
        return held.rewrite(file, change);
      }),
  };
  const config = given.config?.(noted) ?? noted;
  const state = memoryProjectDirectory(files, given.refusals ?? {});
  const layer = Layer.mergeAll(
    Layer.succeed(ProjectConfig, config),
    Layer.succeed(ProjectDirectory, state),
  );
  // What was said, recorded here and asserted once the run has ended: an assertion inside a notification would be dropped with any other defect of it.
  const heard: Array<{
    readonly said: "recorded" | "notRecorded";
    readonly outcome: RecordedExisting;
    readonly interruptible: boolean;
  }> = [];
  const says: RecordedExistingSaid = {
    recorded: (_script, outcome) =>
      Effect.checkInterruptible((interruptible) =>
        Effect.sync(() => {
          heard.push({ said: "recorded", outcome, interruptible });
        }),
      ),
    notRecorded: (_script, outcome) =>
      Effect.checkInterruptible((interruptible) =>
        Effect.sync(() => {
          heard.push({ said: "notRecorded", outcome, interruptible });
        }),
      ),
  };
  const how = { ...HOW, ...given.how };
  const prepare = (id: Option.Option<ScriptId> = Option.some(ALPHA.id)) =>
    Effect.provide(prepareExistingRecord(id, how), layer);
  const prepared = (id?: Option.Option<ScriptId>) =>
    Effect.map(prepare(id), Either.getOrThrow);
  const record = (
    recordable: ExistingRecordable,
    script: ScriptSummary = ALPHA,
    notifications: RecordedExistingSaid = says,
  ) =>
    Effect.provide(
      recordExistingHere(recordable, script, notifications),
      layer,
    );
  return {
    configs,
    files,
    host,
    layer,
    done,
    heard,
    says,
    prepare,
    prepared,
    record,
    text: () => configs.get(PATH)?.text,
  };
};

const refusedOf = (
  answer: Either.Either<ExistingRecordPrepared, ExistingNotPrepared<Why>>,
): ExistingNotPrepared<Why> =>
  Either.match(answer, {
    onLeft: (left) => left,
    onRight: () => {
      throw new Error("prepared where a refusal was expected");
    },
  });

describe("prepareExistingRecord", () => {
  effectTest(
    "each refusal of the rule, with the directory and the file above",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [MemoryConfigFile, Option.Option<ScriptId>, unknown]
        > = [
          [
            { text: "broken" },
            Option.some(ALPHA.id),
            { kind: "unusable", why: "broken" },
          ],
          [
            { unreadable: "EACCES" },
            Option.some(ALPHA.id),
            { kind: "unusable", why: "unreadable EACCES" },
          ],
          [
            { text: "[scripts]\ninvalid" },
            Option.some(ALPHA.id),
            { kind: "unusable", why: "invalid" },
          ],
          [
            { text: `[scripts]\nid=${GAMMA}` },
            Option.some(ALPHA.id),
            { kind: "names-a-script", id: GAMMA },
          ],
          [
            { text: `[scripts]\nid=${ALPHA.id}` },
            Option.none(),
            { kind: "names-a-script", id: ALPHA.id },
          ],
          [
            { text: "version=missing" },
            Option.some(ALPHA.id),
            { kind: "version", found: Option.none() },
          ],
          [
            { text: "version=2999-01-01" },
            Option.some(ALPHA.id),
            { kind: "version", found: Option.some("2999-01-01") },
          ],
        ];
        for (const [here, id, expected] of rows) {
          const w = world({ here, above: { text: "above" } });
          expect<unknown>(refusedOf(yield* w.prepare(id))).toEqual({
            directory: ROOT,
            // A file is here: the one above is not looked for.
            above: Option.none(),
            refused: expected,
          });
          expect(w.done).toEqual([]);
        }
      }),
  );

  effectTest("a file the system will not write: cannot-take unavailable", () =>
    Effect.gen(function* () {
      const w = world({ here: { text: "app=shop", unwritable: "EROFS" } });
      expect(refusedOf(yield* w.prepare())).toEqual({
        directory: ROOT,
        above: Option.none(),
        refused: {
          kind: "cannot-take",
          path: PATH,
          why: { kind: "unavailable", code: "EROFS" },
        },
      });
    }),
  );

  effectTest("a comment where the id would go: cannot-take edit", () =>
    Effect.gen(function* () {
      const w = world({ here: { text: "[scripts]\nno-room" } });
      expect(refusedOf(yield* w.prepare())).toEqual({
        directory: ROOT,
        above: Option.none(),
        refused: { kind: "cannot-take", path: PATH, why: { kind: "edit" } },
      });
      expect(w.text()).toBe("[scripts]\nno-room");
    }),
  );

  effectTest("no file, and a directory that takes none: cannot-create", () =>
    Effect.gen(function* () {
      const w = world({ uncreatable: "EACCES" });
      expect(refusedOf(yield* w.prepare())).toEqual({
        directory: ROOT,
        above: Option.none(),
        refused: { kind: "cannot-create", path: PATH, code: "EACCES" },
      });
      expect(w.configs.size).toBe(0);
    }),
  );

  effectTest(
    "the file above is looked for by name only, and only when nothing is here; it is found for a file with a section, without one, one that does not parse, one nobody may read, a directory and a dangling link, on both arms; it is not found where nothing is above",
    () =>
      Effect.gen(function* () {
        const aboveKinds: ReadonlyArray<MemoryConfigFile> = [
          { text: `[scripts]\nid=${GAMMA}` },
          { text: "app=shop" },
          { text: "broken" },
          { unreadable: "EACCES" },
          { unreadable: "EISDIR" },
          { link: "nowhere" },
        ];
        for (const above of aboveKinds) {
          const fit = world({ above });
          const answer = yield* fit.prepared();
          expect(answer.above).toEqual(Option.some(ABOVE));
          expect(fit.done).toEqual(["readAbove", "creatableHere"]);
          const refused = world({ above, uncreatable: "EACCES" });
          expect(refusedOf(yield* refused.prepare()).above).toEqual(
            Option.some(ABOVE),
          );
          // A file here: nothing above is looked for.
          const here = world({ above, here: { text: "app=shop" } });
          expect((yield* here.prepared()).above).toEqual(Option.none());
          expect(here.done).not.toContain("readAbove");
          expect(here.done).not.toContain("read");
        }
        const alone = world();
        expect((yield* alone.prepared()).above).toEqual(Option.none());
      }),
  );

  effectTest(
    "what is at .bunny/script.json here: none is false; a text, a directory, a symbolic link, a file over 64 KiB and an unreadable file are true; a .bunny that is a link is false, and nothing under it is read",
    () =>
      Effect.gen(function* () {
        const linkHere = (setUp: (w: ReturnType<typeof world>) => void) =>
          Effect.gen(function* () {
            const w = world({});
            setUp(w);
            return { w, seen: (yield* w.prepared()).recordable.linkHere };
          });
        expect((yield* linkHere(() => {})).seen).toBe(false);
        expect(
          (yield* linkHere((w) => w.files.write(LINK, '{"id":7}'))).seen,
        ).toBe(true);
        expect(
          (yield* linkHere((w) => w.files.write(`${LINK}/keep`, ""))).seen,
        ).toBe(true);
        expect(
          (yield* linkHere((w) => {
            w.files.write(`${ROOT}/kept.json`, '{"id":7}');
            w.files.link(LINK, "../kept.json");
          })).seen,
        ).toBe(true);
        expect(
          (yield* linkHere((w) =>
            w.files.write(LINK, "x".repeat(PLAIN_FILE_LIMIT + 1)),
          )).seen,
        ).toBe(true);
        const unreadable = world({
          link: '{"id":7}',
          refusals: { read: "EACCES" },
        });
        expect((yield* unreadable.prepared()).recordable.linkHere).toBe(true);
        const away = yield* linkHere((w) => {
          w.files.write("/elsewhere/script.json", '{"id":7}');
          w.files.link(`${ROOT}/.bunny`, "/elsewhere");
        });
        // Read through the link, the file behind it would be found there, and the answer would be true.
        expect(away.seen).toBe(false);
      }),
  );

  effectTest(
    "a read-only file naming the script is prepared, and nothing is asked of it",
    () =>
      Effect.gen(function* () {
        const w = world({
          here: { text: `[scripts]\nid=${ALPHA.id}`, unwritable: "EROFS" },
        });
        const answer = yield* w.prepared();
        expect(answer.recordable.target).toMatchObject({
          kind: "file",
          row: "already",
        });
        expect(w.done).toEqual([]);
      }),
  );
});

const writtenOf = (outcome: RecordedExisting) => {
  if (outcome.kind !== "written") {
    throw new Error(`written expected, ${outcome.kind} answered`);
  }
  return outcome;
};
const notWrittenOf = (outcome: RecordedExisting) => {
  if (outcome.kind !== "not-written") {
    throw new Error(`not-written expected, ${outcome.kind} answered`);
  }
  return outcome;
};

describe("recordExistingHere", () => {
  effectTest(
    "new file: createHere holds the id, the name and the type, byte for byte",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { recordable } = yield* w.prepared();
        const outcome = writtenOf(yield* w.record(recordable));
        expect(w.text()).toBe(
          "new\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
        expect(outcome).toEqual({
          kind: "written",
          path: PATH,
          wrote: "file",
          name: { kind: "written", value: configuredOf("alpha-standalone") },
          type: { kind: "written", value: "standalone" },
          link: { kind: "none-seen" },
        });
      }),
  );

  effectTest(
    "add-section and fill-section: the text byte for byte, an app block kept",
    () =>
      Effect.gen(function* () {
        const add = world({ here: { text: "app=shop\nsites=x" } });
        expect(
          writtenOf(yield* add.record((yield* add.prepared()).recordable))
            .wrote,
        ).toBe("section");
        expect(add.text()).toBe(
          "app=shop\nsites=x\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
        const fill = world({ here: { text: "app=shop\n[scripts]\nmain=x" } });
        yield* fill.record((yield* fill.prepared()).recordable);
        expect(fill.text()).toBe(
          "app=shop\n[scripts]\nmain=x\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
      }),
  );

  effectTest(
    "a kept name and type that differ are said as kept, with differs",
    () =>
      Effect.gen(function* () {
        const w = world({
          here: { text: "[scripts]\nname=site\ntype=middleware" },
        });
        const outcome = writtenOf(
          yield* w.record((yield* w.prepared()).recordable),
        );
        expect(outcome.name).toEqual({
          kind: "kept",
          value: configuredOf("site"),
          differs: true,
        });
        expect(outcome.type).toEqual({
          kind: "kept",
          value: "middleware",
          differs: true,
        });
        expect(w.text()).toBe("[scripts]\nname=site\ntype=middleware\nid=1001");
        // The same values kept: no difference.
        const same = world({
          here: { text: "[scripts]\nname=alpha-standalone\ntype=standalone" },
        });
        const kept = writtenOf(
          yield* same.record((yield* same.prepared()).recordable),
        );
        expect([kept.name, kept.type]).toEqual([
          {
            kind: "kept",
            value: configuredOf("alpha-standalone"),
            differs: false,
          },
          { kind: "kept", value: "standalone", differs: false },
        ]);
      }),
  );

  effectTest(
    "a name with an invisible character is left out, and the rest is written",
    () =>
      Effect.gen(function* () {
        const w = world();
        const script = scriptOf(1001, "alpha​");
        const outcome = writtenOf(
          yield* w.record((yield* w.prepared()).recordable, script),
        );
        expect(outcome.name).toEqual({
          kind: "left-out",
          answered: "alpha​",
        });
        expect(w.text()).toBe("new\n[scripts]\nid=1001\ntype=standalone");
      }),
  );

  effectTest(
    "a DNS script: answered dns-script before the region, with nothing written, no link here removed and no notification",
    () =>
      Effect.gen(function* () {
        const w = world({ link: '{"id":7}' });
        const { recordable } = yield* w.prepared(Option.some(DNS.id));
        const done = w.done.length;
        expect(yield* w.record(recordable, DNS)).toEqual({
          kind: "dns-script",
          id: DNS.id,
        });
        expect(w.configs.size).toBe(0);
        expect(w.files.read(LINK)?.content).toBe('{"id":7}');
        expect(w.heard).toEqual([]);
        expect(w.done.length).toBe(done);
      }),
  );

  effectTest(
    "a file that names the same script by now: already; another: not-written other, the text unchanged",
    () =>
      Effect.gen(function* () {
        const same = world({ here: { text: "[scripts]\nmain=x" } });
        const { recordable } = yield* same.prepared();
        same.configs.set(PATH, { text: `[scripts]\nmain=x\nid=${ALPHA.id}` });
        expect(yield* same.record(recordable)).toEqual({
          kind: "already",
          path: PATH,
          link: { kind: "none-seen" },
        });
        expect(same.text()).toBe(`[scripts]\nmain=x\nid=${ALPHA.id}`);
        const other = world({ here: { text: "[scripts]\nmain=x" } });
        const judged = (yield* other.prepared()).recordable;
        other.configs.set(PATH, { text: `[scripts]\nmain=x\nid=${GAMMA}` });
        expect(yield* other.record(judged)).toEqual({
          kind: "not-written",
          path: PATH,
          reason: { kind: "other", found: GAMMA },
          row: "fill-section",
        });
        expect(other.text()).toBe(`[scripts]\nmain=x\nid=${GAMMA}`);
      }),
  );

  effectTest(
    "a file that changed; one that appeared, left unchanged; gone; a refused rewrite and a refused creation, with the code",
    () =>
      Effect.gen(function* () {
        const changed = world({ here: { text: "app=shop" } });
        const toChange = (yield* changed.prepared()).recordable;
        changed.configs.set(PATH, { text: "app=shop\nno-room" });
        expect(notWrittenOf(yield* changed.record(toChange))).toMatchObject({
          reason: { kind: "changed" },
          row: "add-section",
        });
        expect(changed.text()).toBe("app=shop\nno-room");

        const appeared = world();
        const toMake = (yield* appeared.prepared()).recordable;
        appeared.configs.set(PATH, { text: "someone's" });
        expect(notWrittenOf(yield* appeared.record(toMake))).toEqual({
          kind: "not-written",
          path: PATH,
          reason: { kind: "appeared" },
          row: "new-file",
        });
        expect(appeared.text()).toBe("someone's");

        const gone = world({ here: { text: "app=shop" } });
        const toRewrite = (yield* gone.prepared()).recordable;
        gone.configs.delete(PATH);
        expect(notWrittenOf(yield* gone.record(toRewrite)).reason).toEqual({
          kind: "gone",
        });
        expect(gone.configs.size).toBe(0);

        const refused = world({ here: { text: "app=shop" } });
        const toRefuse = (yield* refused.prepared()).recordable;
        refused.configs.set(PATH, { text: "app=shop", unwritable: "ENOSPC" });
        expect(notWrittenOf(yield* refused.record(toRefuse))).toEqual({
          kind: "not-written",
          path: PATH,
          reason: { kind: "unavailable", code: "ENOSPC" },
          row: "add-section",
        });

        const creation = world();
        const toCreate = (yield* creation.prepared()).recordable;
        creation.host.uncreatable = "EROFS";
        expect(notWrittenOf(yield* creation.record(toCreate))).toEqual({
          kind: "not-written",
          path: PATH,
          reason: { kind: "unavailable", code: "EROFS" },
          row: "new-file",
        });
        const vanished = world();
        const inDirectory = (yield* vanished.prepared()).recordable;
        vanished.host.uncreatable = "ENOENT";
        expect(
          notWrittenOf(yield* vanished.record(inDirectory)).reason,
        ).toEqual({ kind: "gone" });
      }),
  );

  effectTest(
    "the edit gives no text for a new file's real values: not-written changed at the run's file's path",
    () =>
      Effect.gen(function* () {
        // The stand-in's id is 1: a text for it, none for the real one.
        const w = world({
          how: {
            edit: (text, written) =>
              written.id === ScriptId.make(1)
                ? edit(text, written)
                : Option.none(),
          },
        });
        const outcome = yield* w.record((yield* w.prepared()).recordable);
        expect(outcome).toEqual({
          kind: "not-written",
          path: PATH,
          reason: { kind: "changed" },
          row: "new-file",
        });
        expect(w.done).not.toContain("createHere");
      }),
  );

  effectTest(
    "the link here removed; not removed, with the reason; never touched when none was seen",
    () =>
      Effect.gen(function* () {
        const removed = world({ link: '{"id":7}' });
        expect(
          writtenOf(
            yield* removed.record((yield* removed.prepared()).recordable),
          ).link,
        ).toEqual({ kind: "removed", path: LINK });
        expect(removed.files.read(LINK)).toBeUndefined();

        const held = world({ link: '{"id":7}', refusals: { remove: "EPERM" } });
        expect(
          writtenOf(yield* held.record((yield* held.prepared()).recordable))
            .link,
        ).toEqual({
          kind: "not-removed",
          path: LINK,
          reason: { kind: "unavailable", code: "EPERM" },
        });
        expect(held.files.read(LINK)?.content).toBe('{"id":7}');

        const unseen = world();
        const recordable = (yield* unseen.prepared()).recordable;
        unseen.files.write(LINK, '{"id":7}');
        expect(writtenOf(yield* unseen.record(recordable)).link).toEqual({
          kind: "none-seen",
        });
        expect(unseen.files.read(LINK)?.content).toBe('{"id":7}');
      }),
  );

  effectTest("a forged recordable dies before anything is written", () =>
    Effect.gen(function* () {
      const w = world({ link: '{"id":7}' });
      const real = (yield* w.prepared()).recordable;
      const forged = { ...real } as unknown as ExistingRecordable;
      const exit = yield* Effect.exit(w.record(forged));
      expect(Exit.isFailure(exit) && !Exit.isInterrupted(exit)).toBe(true);
      expect(w.configs.size).toBe(0);
      expect(w.files.read(LINK)?.content).toBe('{"id":7}');
      expect(w.heard).toEqual([]);
    }),
  );

  effectTest(
    "bunny.net answers another id than the one judged: not-written answered-another, said, nothing written, on every row",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [MemoryConfigFile | undefined, string]
        > = [
          [undefined, "new-file"],
          [{ text: "app=shop" }, "add-section"],
          [{ text: "[scripts]\nmain=x" }, "fill-section"],
          [{ text: `[scripts]\nid=${ALPHA.id}` }, "already"],
        ];
        for (const [here, row] of rows) {
          const w = world({
            ...(here === undefined ? {} : { here }),
            link: '{"id":7}',
          });
          const { recordable } = yield* w.prepared();
          const before = w.text();
          const outcome = yield* w.record(recordable, scriptOf(1002, "beta"));
          expect(outcome).toMatchObject({
            kind: "not-written",
            reason: { kind: "answered-another", answered: ScriptId.make(1002) },
            row,
          });
          expect(w.heard.map((heard) => heard.said)).toEqual(["notRecorded"]);
          expect(w.text()).toBe(before);
          expect(w.files.read(LINK)?.content).toBe('{"id":7}');
          expect(w.done).not.toContain("rewrite");
          expect(w.done).not.toContain("createHere");
        }
      }),
  );

  effectTest(
    "a DNS script on the already row is refused too, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const w = world({
          here: { text: `[scripts]\nid=${DNS.id}` },
          link: '{"id":7}',
        });
        const { recordable } = yield* w.prepared(Option.some(DNS.id));
        expect(recordable.target).toMatchObject({ row: "already" });
        expect(yield* w.record(recordable, DNS)).toEqual({
          kind: "dns-script",
          id: DNS.id,
        });
        expect(w.files.read(LINK)?.content).toBe('{"id":7}');
        expect(w.heard).toEqual([]);
      }),
  );

  effectTest(
    "each outcome is said once, through the matching notification, inside the region; a notification that dies is dropped",
    () =>
      Effect.gen(function* () {
        const written = world();
        yield* written.record((yield* written.prepared()).recordable);
        const already = world({ here: { text: `[scripts]\nid=${ALPHA.id}` } });
        yield* already.record((yield* already.prepared()).recordable);
        const refused = world({ here: { text: "app=shop" } });
        const toRefuse = (yield* refused.prepared()).recordable;
        refused.configs.set(PATH, { text: "app=shop", unwritable: "EIO" });
        yield* refused.record(toRefuse);
        expect(
          [written, already, refused].map((w) =>
            w.heard.map((heard) => [
              heard.said,
              heard.outcome.kind,
              heard.interruptible,
            ]),
          ),
        ).toEqual([
          [["recorded", "written", false]],
          [["recorded", "already", false]],
          [["notRecorded", "not-written", false]],
        ]);
        const dying = world({ link: '{"id":7}' });
        const exit = yield* Effect.exit(
          dying.record((yield* dying.prepared()).recordable, ALPHA, {
            recorded: () => Effect.die(new Error("the output broke")),
            notRecorded: () => Effect.die(new Error("the output broke")),
          }),
        );
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(dying.text()).toBeDefined();
        expect(dying.files.read(LINK)).toBeUndefined();
      }),
  );

  effectTest(
    "a notRecorded that dies is dropped: on a refused write and on another id answered, the answer is not-written, and nothing is written or removed",
    () =>
      Effect.gen(function* () {
        const dies: RecordedExistingSaid = {
          recorded: () => Effect.die(new Error("the output broke")),
          notRecorded: () => Effect.die(new Error("the output broke")),
        };
        const refused = world({ here: { text: "app=shop" }, link: '{"id":7}' });
        const toRefuse = (yield* refused.prepared()).recordable;
        refused.configs.set(PATH, { text: "app=shop", unwritable: "EIO" });
        const refusedExit = yield* Effect.exit(
          refused.record(toRefuse, ALPHA, dies),
        );
        expect(refusedExit).toEqual(
          Exit.succeed({
            kind: "not-written",
            path: PATH,
            reason: { kind: "unavailable", code: "EIO" },
            row: "add-section",
          }),
        );
        expect(refused.text()).toBe("app=shop");
        expect(refused.files.read(LINK)?.content).toBe('{"id":7}');

        const another = world({ link: '{"id":7}' });
        const judged = (yield* another.prepared()).recordable;
        const anotherExit = yield* Effect.exit(
          another.record(judged, scriptOf(1002, "beta"), dies),
        );
        expect(anotherExit).toEqual(
          Exit.succeed({
            kind: "not-written",
            path: PATH,
            reason: { kind: "answered-another", answered: ScriptId.make(1002) },
            row: "new-file",
          }),
        );
        expect(another.configs.size).toBe(0);
        expect(another.files.read(LINK)?.content).toBe('{"id":7}');
      }),
  );
});

/** A name as the section holds it, for the expectations. */
const configuredOf = (name: string) =>
  Either.getOrThrow(configuredNameFrom(name));

describe("recordExistingHere under an interrupt", () => {
  /** A file service whose `method` signals `started`, then waits for `release` before it goes on: with `fails`, it then fails with that code instead of delegating. */
  const held =
    (
      method: "rewrite" | "createHere",
      started: Deferred.Deferred<void>,
      release: Deferred.Deferred<void>,
      fails?: string,
    ) =>
    (config: ProjectConfigService): ProjectConfigService => {
      const wait = Effect.zipRight(
        Deferred.succeed(started, undefined),
        Deferred.await(release),
      );
      const failing = (path: string) =>
        Effect.fail(
          new ProjectFileUnavailable({
            path,
            operation: "write",
            code: fails ?? "EIO",
          }),
        );
      return method === "rewrite"
        ? {
            ...config,
            rewrite: (file, change) =>
              Effect.zipRight(
                wait,
                fails === undefined
                  ? config.rewrite(file, change)
                  : failing(file.path),
              ),
          }
        : {
            ...config,
            createHere: (text) =>
              Effect.zipRight(
                wait,
                fails === undefined ? config.createHere(text) : failing(PATH),
              ),
          };
    };

  const interrupted = (
    method: "rewrite" | "createHere",
    here: MemoryConfigFile | undefined,
    fails?: string,
  ) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const w = world({
        ...(here === undefined ? {} : { here }),
        link: '{"id":7}',
        config: held(method, started, release, fails),
      });
      const { recordable } = yield* w.prepared();
      const fiber = yield* Effect.fork(w.record(recordable));
      yield* Deferred.await(started);
      // A direct interrupt would wait on the held region: it is forked, the write released, and then joined.
      const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
      yield* Deferred.succeed(release, undefined);
      const exit = yield* Fiber.join(interrupting);
      return { w, exit };
    });

  effectTest(
    "an interrupt while the rewrite is held: the write, the removal and recorded all happen",
    () =>
      Effect.gen(function* () {
        const { w, exit } = yield* interrupted("rewrite", {
          text: "app=shop",
        });
        expect(w.text()).toBe(
          "app=shop\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.heard.map((heard) => heard.said)).toEqual(["recorded"]);
        expect(Exit.isInterrupted(exit)).toBe(true);
      }),
  );

  effectTest("the same with createHere", () =>
    Effect.gen(function* () {
      const { w, exit } = yield* interrupted("createHere", undefined);
      expect(w.text()).toBe(
        "new\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
      );
      expect(w.files.read(LINK)).toBeUndefined();
      expect(w.heard.map((heard) => heard.said)).toEqual(["recorded"]);
      expect(Exit.isInterrupted(exit)).toBe(true);
    }),
  );

  effectTest(
    "an interrupt while a refused rewrite is held: notRecorded is called inside the region",
    () =>
      Effect.gen(function* () {
        const { w, exit } = yield* interrupted(
          "rewrite",
          { text: "app=shop" },
          "ENOSPC",
        );
        expect(w.text()).toBe("app=shop");
        expect(w.files.read(LINK)?.content).toBe('{"id":7}');
        expect(
          w.heard.map((heard) => [heard.said, heard.interruptible]),
        ).toEqual([["notRecorded", false]]);
        expect(Exit.isInterrupted(exit)).toBe(true);
      }),
  );

  effectTest(
    "control: the same held rewrite run outside recordExistingHere is cut by the interrupt, and nothing is removed",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          here: { text: "app=shop" },
          link: '{"id":7}',
          config: held("rewrite", started, release),
        });
        const { recordable } = yield* w.prepared();
        // The same write the use case makes, with no region around it.
        const bare = Effect.flatMap(ProjectConfig, (config) =>
          recordable.target.kind === "file"
            ? config.rewrite(recordable.target.file, (text) =>
                Either.right(`${text}\n[scripts]\nid=1001`),
              )
            : Effect.die("a file was expected"),
        ).pipe(
          Effect.zipRight(
            Effect.flatMap(ProjectDirectory, (state) =>
              state.remove(ROOT, "script.json"),
            ),
          ),
        );
        const fiber = yield* Effect.fork(Effect.provide(bare, w.layer));
        yield* Deferred.await(started);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Deferred.succeed(release, undefined);
        expect(Exit.isInterrupted(yield* Fiber.join(interrupting))).toBe(true);
        expect(w.text()).toBe("app=shop");
        expect(w.files.read(LINK)?.content).toBe('{"id":7}');
      }),
  );
});

describe("bound: the run was given its configuration file", () => {
  /** The named file: another name than `bunny.jsonc`, in the working directory. */
  const NAMED = `${ROOT}/scripts.jsonc`;
  const dies =
    (name: string) =>
    (..._given: ReadonlyArray<unknown>): Effect.Effect<never> =>
      Effect.dieMessage(`ProjectDirectory.${name} was called`);
  const dying: ProjectDirectoryService = {
    locate: dies("locate"),
    pathOf: () => {
      throw new Error("ProjectDirectory.pathOf was called");
    },
    read: dies("read"),
    write: dies("write"),
    readPlain: dies("readPlain"),
    remove: dies("remove"),
  };

  effectTest(
    "bound: the named file, of another name, is judged and written; the working directory's bunny.jsonc untouched",
    () =>
      Effect.gen(function* () {
        const w = world({ here: { text: "app=shop" }, bound: NAMED });
        w.configs.set(NAMED, { text: "app=named" });
        const prepared = yield* w.prepared();
        expect(prepared.recordable.target).toMatchObject({
          kind: "file",
          row: "add-section",
          file: { path: NAMED },
        });
        const outcome = writtenOf(yield* w.record(prepared.recordable));
        expect(outcome).toMatchObject({ path: NAMED, wrote: "section" });
        expect(w.configs.get(NAMED)?.text).toBe(
          "app=named\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
        expect(w.text()).toBe("app=shop");
      }),
  );

  effectTest(
    "bound to a missing file: new-file made by createHere at its name",
    () =>
      Effect.gen(function* () {
        const w = world({ here: { text: "app=shop" }, bound: NAMED });
        const prepared = yield* w.prepared();
        expect(prepared.recordable.target).toEqual({
          kind: "new",
          at: { kind: "here", path: NAMED },
        });
        const outcome = writtenOf(yield* w.record(prepared.recordable));
        expect(outcome).toMatchObject({ path: NAMED, wrote: "file" });
        expect(w.done).toEqual(["creatableHere", "createHere"]);
        expect(w.configs.get(NAMED)?.text).toBe(
          "new\n[scripts]\nid=1001\nname=alpha-standalone\ntype=standalone",
        );
        expect(w.text()).toBe("app=shop");
      }),
  );

  effectTest("bound: no readAbove", () =>
    Effect.gen(function* () {
      const w = world({ above: { text: "above" }, bound: NAMED });
      const prepared = yield* w.prepared();
      expect(prepared.above).toEqual(Option.none());
      expect(w.done).not.toContain("readAbove");
      expect(w.done).not.toContain("read");
    }),
  );

  effectTest(
    "bound: linkSeenHere reads nothing (a ProjectDirectory that dies), and both links are left",
    () =>
      Effect.gen(function* () {
        const w = world({ link: '{"id":7}', bound: NAMED });
        w.files.write(`${ROOT}/elsewhere/.bunny/script.json`, '{"id":9}');
        const prepared = yield* prepareExistingRecord(
          Option.some(ALPHA.id),
          HOW,
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
          Effect.map(Either.getOrThrow),
        );
        expect(prepared.recordable.linkHere).toBe(false);
        const outcome = yield* recordExistingHere(
          prepared.recordable,
          ALPHA,
          w.says,
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
        );
        expect(writtenOf(outcome).link).toEqual({ kind: "none-seen" });
        expect(w.files.read(LINK)?.content).toBe('{"id":7}');
        expect(
          w.files.read(`${ROOT}/elsewhere/.bunny/script.json`)?.content,
        ).toBe('{"id":9}');
      }),
  );

  effectTest(
    "bound: a new file the edit refuses is named by the run's file's path",
    () =>
      Effect.gen(function* () {
        const refusing = world({
          bound: NAMED,
          how: { edit: () => Option.none() },
        });
        expect(refusedOf(yield* refusing.prepare()).refused).toEqual({
          kind: "cannot-take",
          path: NAMED,
          why: { kind: "edit" },
        });
        // The stand-in's id is 1: a text for it, none for the real one.
        const late = world({
          bound: NAMED,
          how: {
            edit: (text, written) =>
              written.id === ScriptId.make(1)
                ? edit(text, written)
                : Option.none(),
          },
        });
        expect(yield* late.record((yield* late.prepared()).recordable)).toEqual(
          {
            kind: "not-written",
            path: NAMED,
            reason: { kind: "changed" },
            row: "new-file",
          },
        );
        expect(late.configs.has(NAMED)).toBe(false);
      }),
  );
});

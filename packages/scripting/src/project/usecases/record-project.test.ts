import { describe, expect } from "bun:test";
import {
  PROJECT_CONFIG_READ_LIMIT,
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigRefusals,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProjectConfigOn,
  memoryProjectDirectory,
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
  configured,
  type FormatWhy,
  PROJECT_FORMAT,
} from "../../testing/project-format.ts";
import type { KindGiven, ProjectRecordHow } from "../domain/recording.ts";
import { fetchedProject } from "../domain/scaffold.ts";
import { defaultTemplate } from "../domain/template.ts";
import {
  type CreationRecordHow,
  prepareCreationRecord,
} from "./record-created-here.ts";
import {
  type ProjectRefused,
  type RecordedProject,
  recordProject,
} from "./record-project.ts";

const WORK = "/work";
const DIR = "/work/demo";
const FILE = `${DIR}/bunny.jsonc`;
const LINK = `${DIR}/.bunny/script.json`;
const CATALOGUE: KindGiven = { origin: "catalogue", kind: "standalone" };

interface World {
  /** What each notification does before it is heard, in place of nothing. */
  readonly says?: {
    readonly recorded?: Effect.Effect<void>;
    readonly refused?: Effect.Effect<void>;
  };
  /** The project's `bunny.jsonc`, as the template shipped it. */
  readonly text?: string;
  /** The link file beside it, as the install left it. */
  readonly link?: string;
  /** What the config service does in place of a method, handed the real one. */
  readonly config?: (
    real: ProjectConfigService,
  ) => Partial<ProjectConfigService>;
  readonly how?: Partial<ProjectRecordHow<FormatWhy>>;
  readonly kind?: KindGiven;
}

const world = (given: World = {}) => {
  const files = new MemoryFiles(WORK);
  files.write(`${DIR}/src/main.ts`, "export default {};\n");
  if (given.text !== undefined) files.write(FILE, given.text);
  if (given.link !== undefined) files.write(LINK, given.link, 0o600);
  const refusals: MemoryConfigRefusals = {};
  const linkRefusals: MemoryDirectoryRefusals = {};
  const real = memoryProjectConfigOn(files, WORK, refusals);
  const done: string[] = [];
  const config: ProjectConfigService = {
    ...real,
    rewrite: (file, change) =>
      Effect.suspend(() => {
        done.push("rewrite");
        return real.rewrite(file, change);
      }),
    createIn: (directory, text) =>
      Effect.suspend(() => {
        done.push("createIn");
        return real.createIn(directory, text);
      }),
    ...given.config?.(real),
  };
  const layer = Layer.mergeAll(
    Layer.succeed(ProjectConfig, config),
    Layer.succeed(
      ProjectDirectory,
      memoryProjectDirectory(files, linkRefusals),
    ),
  );
  const heard: Array<RecordedProject | ProjectRefused<FormatWhy>> = [];
  const project = fetchedProject(DIR, defaultTemplate("standalone"));
  const run = () =>
    recordProject(
      project,
      { kind: given.kind ?? CATALOGUE, directoryName: "demo" },
      { ...PROJECT_FORMAT, ...given.how },
      {
        recorded: (answer) =>
          Effect.zipRight(
            given.says?.recorded ?? Effect.void,
            Effect.sync(() => void heard.push(answer)),
          ),
        refused: (answer) =>
          Effect.zipRight(
            given.says?.refused ?? Effect.void,
            Effect.sync(() => void heard.push(answer)),
          ),
      },
    ).pipe(Effect.provide(layer));
  return {
    files,
    refusals,
    linkRefusals,
    done,
    heard,
    run,
    project,
    layer,
    text: () => files.read(FILE)?.content,
  };
};

const recorded = (answer: RecordedProject | ProjectRefused<FormatWhy>) => {
  if (answer.kind !== "recorded")
    throw new Error(`refused: ${answer.refused.reason.kind}`);
  return answer;
};
const refused = (answer: RecordedProject | ProjectRefused<FormatWhy>) => {
  if (answer.kind !== "refused") throw new Error("recorded");
  return answer;
};

const RECORDS =
  "[scripts]\nid=5\nzone=7\nbinding=z\nname=template\ntype=standalone";

describe("recordProject: the record of step 7", () => {
  effectTest(
    "no file: one is made with the name and the type, and a file above is named",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write(`${WORK}/bunny.jsonc`, "above");
        const answer = recorded(yield* w.run());
        expect(w.text()).toBe("new\n[scripts]\nname=demo\ntype=standalone");
        expect(answer).toMatchObject({
          path: FILE,
          wrote: "file",
          name: { kind: "written", value: configured("demo") },
          type: { kind: "written", value: "standalone" },
          above: Option.some(`${WORK}/bunny.jsonc`),
        });
        expect(w.done).toEqual(["createIn"]);
        expect(w.heard).toEqual([answer]);
      }),
  );

  effectTest(
    "a template's records: taken out and the name replaced, in one write, and the lines come from what the write took out",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS });
        const answer = recorded(yield* w.run());
        expect(w.text()).toBe("[scripts]\ntype=standalone\nname=demo");
        expect(answer.removed).toEqual({
          ids: [5],
          zoneLists: 1,
          zones: 1,
          bindings: ["z"],
          name: Option.some("template"),
        });
        expect(answer.name).toEqual({
          kind: "replaced",
          value: configured("demo"),
          old: "template",
        });
        expect(w.done).toEqual(["rewrite"]);
      }),
  );

  effectTest(
    "the column, no: a comment beside an account key refuses, and nothing is written",
    () =>
      Effect.gen(function* () {
        const w = world({ text: `${RECORDS}\ncomment` });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "records-held",
          cause: { kind: "comment" },
        });
        expect(answer.removed).toEqual({ kind: "none" });
        expect(answer.refused.nameStays).toEqual(Option.some(true));
        expect(w.done).toEqual([]);
        expect(w.text()).toBe(`${RECORDS}\ncomment`);
      }),
  );

  effectTest(
    "the column, yes: a link beside that names a script refuses after the removals are written, and the link is left",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS, link: `{"id":9}` });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason.kind).toBe("linked-elsewhere");
        // A link that names a script is never one to remove.
        expect(answer.refused.linkBeside).toBe(false);
        expect(answer.removed).toEqual({
          kind: "written",
          what: {
            ids: [5],
            zoneLists: 1,
            zones: 1,
            bindings: ["z"],
            name: Option.some("template"),
          },
        });
        expect(w.text()).toBe("[scripts]\ntype=standalone");
        expect(answer.refused.nameStays).toEqual(Option.some(false));
        expect(w.files.read(LINK)?.content).toBe(`{"id":9}`);
        expect(w.done).toEqual(["rewrite"]);
      }),
  );

  effectTest(
    "the column, yes, and the removals' write fails: removed is failed with its code, and the template's name is said to stay",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS, link: `{"id":9}` });
        w.refusals.write = { [FILE]: "EROFS" };
        const answer = refused(yield* w.run());
        expect(answer.removed).toEqual({ kind: "failed", code: "EROFS" });
        expect(answer.refused.nameStays).toEqual(Option.some(true));
        expect(w.text()).toBe(RECORDS);
      }),
  );

  effectTest(
    "the column, n/a: a file that cannot say refuses, and nothing is written",
    () =>
      Effect.gen(function* () {
        const w = world({ text: "broken" });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "unusable",
          why: "broken",
        });
        expect(answer.removed).toEqual({ kind: "none" });
        expect(w.done).toEqual([]);
      }),
  );

  effectTest(
    "the empty set: no section and no version refuses, and no rewrite is called",
    () =>
      Effect.gen(function* () {
        const w = world({ text: "version=missing" });
        expect(refused(yield* w.run()).refused.reason.kind).toBe("version");
        expect(w.done).toEqual([]);
      }),
  );

  effectTest(
    "a section that says it all, and a type-only link beside it: no rewrite, and the link removed",
    () =>
      Effect.gen(function* () {
        const w = world({
          text: "[scripts]\nname=demo\ntype=standalone",
          link: `{"scriptType":1}`,
        });
        const answer = recorded(yield* w.run());
        expect(answer.wrote).toBe("nothing");
        expect(answer.link).toEqual({ kind: "removed", path: LINK });
        expect(w.done).toEqual([]);
        expect(w.files.read(LINK)).toBeUndefined();
      }),
  );

  effectTest(
    "a type-only link that cannot be removed: said, and nothing else changes",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS, link: `{"scriptType":1}` });
        w.linkRefusals.remove = "EPERM";
        const answer = recorded(yield* w.run());
        expect(answer.link).toMatchObject({ kind: "not-removed", path: LINK });
        expect(w.files.read(LINK)?.content).toBe(`{"scriptType":1}`);
      }),
  );

  effectTest(
    "a file the system will not let be written: cannot-take, unavailable, nothing written, and no suffix data lost",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS });
        w.refusals.write = { [FILE]: "EACCES" };
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "cannot-take",
          why: { kind: "unavailable", code: "EACCES" },
        });
        expect(answer.removed).toEqual({ kind: "none" });
        expect(Option.map(answer.refused.held, (held) => held.ids)).toEqual(
          Option.some([5]),
        );
      }),
  );

  effectTest("a directory that takes no file: cannot-create", () =>
    Effect.gen(function* () {
      const w = world();
      w.refusals.create = { [DIR]: "EROFS" };
      expect(refused(yield* w.run()).refused.reason).toEqual({
        kind: "cannot-create",
        code: "EROFS",
      });
    }),
  );

  effectTest(
    "an insertion the text cannot take: the removals alone are written (yes), and cannot-take, edit",
    () =>
      Effect.gen(function* () {
        const w = world({ text: `${RECORDS}\nno-room` });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "cannot-take",
          why: { kind: "edit" },
        });
        expect(answer.removed).toMatchObject({ kind: "written" });
        expect(w.text()).toBe("[scripts]\ntype=standalone\nno-room");
      }),
  );

  effectTest(
    "a file over the bound: not-plain, too-long, and nothing is read or written",
    () =>
      Effect.gen(function* () {
        const big = `[scripts]\nid=5\n${"x".repeat(PROJECT_CONFIG_READ_LIMIT)}`;
        const w = world({ text: big });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "not-plain",
          why: "too-long",
        });
        expect(answer.refused.held).toEqual(Option.none());
        expect(w.done).toEqual([]);
        expect(w.text()).toBe(big);
      }),
  );

  effectTest(
    "an insertion the text cannot take, and nothing to remove: refused with no rewrite at all",
    () =>
      Effect.gen(function* () {
        const w = world({ text: "[scripts]\nno-room" });
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "cannot-take",
          why: { kind: "edit" },
        });
        expect(answer.removed).toEqual({ kind: "none" });
        expect(w.done).toEqual([]);
        expect(w.text()).toBe("[scripts]\nno-room");
      }),
  );

  effectTest(
    "the refusal's region: an interrupt that arrives while a refusal with its removals written is said waits for the rest; the removals stay written",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          text: RECORDS,
          link: `{"id":9}`,
          says: {
            refused: Effect.zipRight(
              Deferred.succeed(reached, undefined),
              Deferred.await(release),
            ),
          },
        });
        const fiber = yield* Effect.fork(w.run());
        yield* Deferred.await(reached);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Deferred.succeed(release, undefined);
        expect(Exit.isInterrupted(yield* Fiber.join(interrupting))).toBe(true);
        // The notification ran to its end, and heard the removals written.
        expect(w.heard.map((answer) => refused(answer).removed.kind)).toEqual([
          "written",
        ]);
        expect(w.text()).toBe("[scripts]\ntype=standalone");
      }),
  );

  effectTest(
    "a notification that dies is dropped: a record is answered as it would have been, and nothing dies",
    () =>
      Effect.gen(function* () {
        const w = world({
          text: RECORDS,
          says: { recorded: Effect.die(new Error("the output broke")) },
        });
        const exit = yield* Effect.exit(w.run());
        expect(Exit.isSuccess(exit)).toBe(true);
        if (Exit.isSuccess(exit)) {
          expect(recorded(exit.value).removed.ids).toEqual([5]);
        }
        expect(w.heard).toEqual([]);
        expect(w.text()).toBe("[scripts]\ntype=standalone\nname=demo");
      }),
  );

  effectTest(
    "a notification that dies is dropped: a refusal is answered as it would have been, and nothing dies",
    () =>
      Effect.gen(function* () {
        const w = world({
          text: `${RECORDS}\ncomment`,
          says: { refused: Effect.die(new Error("the output broke")) },
        });
        const exit = yield* Effect.exit(w.run());
        expect(Exit.isSuccess(exit)).toBe(true);
        if (Exit.isSuccess(exit)) {
          expect(refused(exit.value).refused.reason).toEqual({
            kind: "records-held",
            cause: { kind: "comment" },
          });
        }
        expect(w.heard).toEqual([]);
      }),
  );

  effectTest(
    "the kind answered under each origin: a custom repository without --type takes the section's",
    () =>
      Effect.gen(function* () {
        const w = world({
          text: "[scripts]\ntype=middleware",
          kind: { origin: "custom", kind: Option.none() },
        });
        const answer = recorded(yield* w.run());
        expect(answer.projectKind).toEqual({
          chosen: "middleware",
          names: true,
        });
        expect(answer.type).toEqual({
          kind: "kept",
          value: "middleware",
          differs: false,
        });
      }),
  );

  effectTest(
    "a project this module did not make dies before anything is read",
    () =>
      Effect.gen(function* () {
        const w = world({ text: RECORDS });
        const forged = Object.assign({}, w.project, { directory: DIR });
        const exit = yield* Effect.exit(
          recordProject(
            forged,
            { kind: CATALOGUE, directoryName: "demo" },
            PROJECT_FORMAT,
            {
              recorded: () => Effect.void,
              refused: () => Effect.void,
            },
          ).pipe(Effect.provide(w.layer)),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(w.text()).toBe(RECORDS);
      }),
  );
});

describe("recordProject: the text changed between the gather and the write", () => {
  effectTest(
    "a file that appeared before createIn: changed, and it is left as it is",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: (real) => ({
            createIn: (directory, text) =>
              Effect.suspend(() => {
                files.write(FILE, "appeared");
                return real.createIn(directory, text);
              }),
          }),
        });
        const files = w.files;
        expect(refused(yield* w.run()).refused.reason).toEqual({
          kind: "changed",
        });
        expect(w.text()).toBe("appeared");
      }),
  );

  effectTest(
    "a file gone before the rewrite: changed, with the gathered records",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        const w = world({
          text: RECORDS,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                files?.removeTree(FILE);
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({ kind: "changed" });
        expect(Option.map(answer.refused.held, (held) => held.ids)).toEqual(
          Option.some([5]),
        );
      }),
  );

  effectTest(
    "a link put at the name before the rewrite: ELOOP, changed, and nothing written where it leads",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        const w = world({
          text: RECORDS,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                files?.write(`${WORK}/theirs.jsonc`, "theirs");
                files?.removeTree(FILE);
                files?.link(FILE, `${WORK}/theirs.jsonc`);
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        expect(refused(yield* w.run()).refused.reason).toEqual({
          kind: "changed",
        });
        expect(w.files.read(`${WORK}/theirs.jsonc`)?.content).toBe("theirs");
      }),
  );

  effectTest(
    "the post-condition failing, through a forged edit: changed, nothing written",
    () =>
      Effect.gen(function* () {
        const w = world({
          text: RECORDS,
          how: { edit: (text) => Option.map(text, (held) => `${held}\nid=5`) },
        });
        expect(refused(yield* w.run()).refused.reason).toEqual({
          kind: "changed",
        });
        expect(w.text()).toBe(RECORDS);
      }),
  );

  effectTest(
    "a removal refused at the write: records-held, with the cause written meanwhile",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        const w = world({
          text: RECORDS,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                files?.write(FILE, `${RECORDS}\ncomment`);
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "records-held",
          cause: { kind: "comment" },
        });
        expect(w.text()).toBe(`${RECORDS}\ncomment`);
      }),
  );

  effectTest(
    "the column, yes, and the removals refused at the write (a comment written meanwhile): removed none, the file as it was",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        const w = world({
          text: RECORDS,
          link: `{"id":9}`,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                files?.write(FILE, `${RECORDS}\ncomment`);
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        const answer = refused(yield* w.run());
        expect(answer.refused.reason.kind).toBe("linked-elsewhere");
        expect(answer.removed).toEqual({ kind: "none" });
        // Nothing was taken out: the template's name stays.
        expect(answer.refused.nameStays).toEqual(Option.some(true));
        expect(w.text()).toBe(`${RECORDS}\ncomment`);
        expect(w.heard).toEqual([answer]);
      }),
  );

  effectTest(
    "an insertion refused at the write: cannot-take, edit, and the removals alone written through the same function",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        let first = true;
        const w = world({
          text: RECORDS,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                if (first) files?.write(FILE, `${RECORDS}\nno-room`);
                first = false;
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        const answer = refused(yield* w.run());
        expect(answer.refused.reason).toEqual({
          kind: "cannot-take",
          why: { kind: "edit" },
        });
        expect(answer.removed).toMatchObject({ kind: "written" });
        expect(w.text()).toBe("[scripts]\ntype=standalone\nno-room");
      }),
  );

  effectTest(
    "a success whose text changed: id 5 at the gather, 6 at the write, and the answer says 6",
    () =>
      Effect.gen(function* () {
        let files: MemoryFiles | undefined;
        const w = world({
          text: RECORDS,
          config: (real) => ({
            rewrite: (file, change) =>
              Effect.suspend(() => {
                files?.write(FILE, RECORDS.replace("id=5", "id=6"));
                return real.rewrite(file, change);
              }),
          }),
        });
        files = w.files;
        expect(recorded(yield* w.run()).removed.ids).toEqual([6]);
      }),
  );
});

describe("prepareCreationRecord: init's form, gathered and judged in the project", () => {
  const how: CreationRecordHow = {
    edit: () => Option.some("edited"),
    keysIn: () => Option.none(),
  };
  const prepared = (w: ReturnType<typeof world>) =>
    prepareCreationRecord(
      w.project,
      {
        name: Option.some("demo"),
        kind: Option.some("standalone"),
        directoryName: "demo",
      },
      { wantsZone: true },
      {
        ...how,
        judge: PROJECT_FORMAT.judge,
        unreadable: PROJECT_FORMAT.unreadable,
      },
    ).pipe(Effect.provide(w.layer));

  effectTest(
    "a bunny.jsonc that is a link: not-plain, and nothing is read through it",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write(`${WORK}/theirs.jsonc`, "[scripts]\nid=9");
        w.files.link(FILE, `${WORK}/theirs.jsonc`);
        expect(yield* prepared(w)).toEqual(
          Either.left({
            directory: DIR,
            refused: { kind: "not-plain", why: "link" },
            // Nothing of the file was read: whether it names another name is not known.
            sectionRead: false,
          }),
        );
      }),
  );

  effectTest(
    "the link beside the project counts, whether or not there is a file, with its absolute path",
    () =>
      Effect.gen(function* () {
        const w = world({ link: `{"id":9}` });
        expect(yield* prepared(w)).toMatchObject(
          Either.left({
            refused: { kind: "linked-elsewhere", link: LINK },
            // No file: nothing in it is unknown.
            sectionRead: true,
          }),
        );
      }),
  );

  effectTest(
    "no file: the recordable carries the project's directory, and a file above is named",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write(`${WORK}/bunny.jsonc`, "above");
        const answer = Either.getOrThrow(yield* prepared(w));
        const { target } = answer.recordable;
        expect(
          target.kind === "new" &&
            target.at.kind === "project" &&
            target.at.project.directory,
        ).toBe(DIR);
        expect(answer.above).toEqual(Option.some(`${WORK}/bunny.jsonc`));
        expect(answer.name).toEqual({ value: "demo", from: "given" });
      }),
  );

  effectTest(
    "a project this module did not make dies before anything is read",
    () =>
      Effect.gen(function* () {
        const w = world();
        const forged = Object.assign({}, w.project, { directory: DIR });
        const exit = yield* Effect.exit(
          prepareCreationRecord(
            forged,
            { name: Option.none(), kind: Option.none(), directoryName: "demo" },
            { wantsZone: true },
            {
              ...how,
              judge: PROJECT_FORMAT.judge,
              unreadable: PROJECT_FORMAT.unreadable,
            },
          ).pipe(Effect.provide(w.layer)),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      }),
  );
});

// A compile test: no caller hands in a directory or a link fact. Each line below fails to compile if `where` takes a directory as text beside `here`, or `given` takes the file or the link.
type Where = Parameters<typeof prepareCreationRecord>[0];
type Given = Parameters<typeof prepareCreationRecord>[1];
const whereTakesNoDirectory: Extract<Where, { kind: "here" }> extends {
  directory: unknown;
}
  ? false
  : true = true;
const givenTakesNoFact: "file" extends keyof Given
  ? false
  : "link" extends keyof Given
    ? false
    : true = true;
void whereTakesNoDirectory;
void givenTakesNoFact;

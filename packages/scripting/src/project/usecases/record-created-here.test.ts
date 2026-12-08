import { describe, expect, test } from "bun:test";
import {
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
  type ProjectDirectoryService,
} from "@bunny.net/effect-kit";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import {
  type MemoryConfigFile,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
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
  type CreatableKind,
  type NewScript,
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
  CreatedKeysIn,
  CreationWritten,
  RecordCreated,
  TextJudged,
} from "../domain/recording.ts";
import { fetchedProject } from "../domain/scaffold.ts";
import { customTemplate } from "../domain/template.ts";
import { removeLinkBeside } from "./project-script.ts";
import {
  type CreatedHere,
  type CreatedHereSaid,
  type CreationJudge,
  CreationRecordable,
  type CreationRecordHow,
  NewScriptNotRecorded,
  prepareCreationRecord,
  recordCreatedHere,
} from "./record-created-here.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: a text has a section when it holds a line `[scripts]`, a key is a line `key=value` (a zone is `zone=<id>:<name>`), and it takes an edit when it holds the word `takes`. The use cases know no format, only the two functions they are handed.
const keysIn: CreatedKeysIn = (text) => {
  const lines = text.split("\n");
  if (!lines.includes("[scripts]")) return Option.none();
  const id = lines.find((line) => line.startsWith("id="));
  return Option.some({
    id: Option.map(Option.fromNullable(id), (line) =>
      ScriptId.make(Number(line.slice(3))),
    ),
    name: lines.some((line) => line.startsWith("name=")),
    type: lines.some((line) => line.startsWith("type=")),
    zones: lines.filter((line) => line.startsWith("zone=")).length,
  });
};
const keyLines = (written: CreationWritten): string[] => [
  `id=${written.id}`,
  ...Option.toArray(Option.map(written.name, (name) => `name=${name}`)),
  ...Option.toArray(Option.map(written.type, (type) => `type=${type}`)),
  ...Option.toArray(
    Option.map(
      written.zone,
      (zone) => `zone=${zone.id}:${Option.getOrElse(zone.name, () => "")}`,
    ),
  ),
];
const edit: RecordCreated = (text, written) =>
  Option.match(text, {
    onNone: () =>
      Option.some(["new", "[scripts]", ...keyLines(written)].join("\n")),
    onSome: (held) =>
      held.includes("takes")
        ? Option.some(
            [
              held,
              ...(held.split("\n").includes("[scripts]") ? [] : ["[scripts]"]),
              ...keyLines(written),
            ].join("\n"),
          )
        : Option.none(),
  });

const ROOT = "/work/project";
const PATH = `${ROOT}/bunny.jsonc`;
const ABOVE = "/work/bunny.jsonc";
const LINK = `${ROOT}/.bunny/script.json`;
const LINK_ABOVE = "/work/.bunny/script.json";
const KIND_ONLY = `{"scriptType":1}`;

type Why = "broken" | `unreadable ${string}`;

interface World {
  /** The text of the working directory's file; none for a directory that has no file. */
  readonly text?: string;
  /** The link file beside it. */
  readonly link?: string;
  /** What the repository's `create` does in place of creating; it is handed the real one. */
  readonly create?: (
    real: ScriptRepositoryService["create"],
  ) => ScriptRepositoryService["create"];
  readonly how?: Partial<CreationRecordHow>;
  /** The file the run was given, absolute: the service is bound to it. */
  readonly bound?: string;
}

const world = (given: World = {}) => {
  const files = new Map<string, MemoryConfigFile>([
    [ABOVE, { text: "above takes" }],
    ...(given.text === undefined
      ? []
      : ([[PATH, { text: given.text }]] as const)),
  ]);
  const links = new MemoryFiles(ROOT);
  if (given.link !== undefined) links.write(LINK, given.link, 0o600);
  links.write(LINK_ABOVE, KIND_ONLY, 0o600);
  const refusals: MemoryDirectoryRefusals = {};
  // The code the system refuses a new file in the working directory with; nothing when it takes one.
  const host: { uncreatable: string | undefined } = { uncreatable: undefined };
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
  const held = memoryProjectConfig(files, {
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
  const config: ProjectConfigService = {
    ...held,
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
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, repository),
    Layer.succeed(ProjectConfig, config),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(links, refusals)),
  );
  // What was said, recorded here and asserted once the run has ended: an assertion inside a notification would be dropped with any other defect of it.
  const heard: string[] = [];
  const says: CreatedHereSaid = {
    creating: Effect.acquireRelease(
      Effect.sync(() => void heard.push("creating")),
      () => Effect.sync(() => void heard.push("creating ended")),
    ),
    created: (script) =>
      Effect.sync(() => void heard.push(`created ${script.name}`)),
    creationFailed: (failure) =>
      Effect.sync(() => void heard.push(`creation failed ${failure._tag}`)),
    recorded: (script, file) =>
      Effect.sync(
        () =>
          void heard.push(
            `recorded ${script.name} in the ${file.wrote} ${file.path}`,
          ),
      ),
    notRecorded: (failure) =>
      Effect.sync(() => void heard.push(`not recorded ${failure.reason.kind}`)),
  };
  const how: CreationRecordHow = { edit, keysIn, ...given.how };
  const scripts = Effect.sync(() => createdCount);
  const textHere = () => files.get(PATH)?.text;
  return {
    files,
    links,
    refusals,
    host,
    layer,
    heard,
    says,
    how,
    scripts,
    asked,
    config,
    done,
    textHere,
  };
};
type TestWorld = ReturnType<typeof world>;

/** How this test's format judges a text, as the command's reader judges a `bunny.jsonc`: the use case gathers, and asks this of what it read. */
const judge: CreationJudge<Why> = {
  judge: (text): TextJudged<Why> => {
    if (text.includes("broken")) return { kind: "unusable", why: "broken" };
    const lines = text.split("\n");
    const value = (key: string) =>
      Option.map(
        Option.fromNullable(lines.find((line) => line.startsWith(`${key}=`))),
        (line) => line.slice(key.length + 1),
      );
    if (!lines.includes("[scripts]")) {
      return { kind: "no-section", version: "known" };
    }
    return {
      kind: "section",
      id: Option.map(value("id"), (id) => ScriptId.make(Number(id))),
      name: Option.map(value("name"), (name) =>
        Either.getOrThrow(configuredNameFrom(name)),
      ),
      type: Option.map(value("type"), (type) =>
        type === "middleware" ? "middleware" : "standalone",
      ),
      listed: lines.filter((line) => line.startsWith("zone=")),
    };
  },
  unreadable: (code) => `unreadable ${code}`,
};

/** What `create` hands in: nothing given, and the working directory's name. */
const GIVEN = {
  name: Option.none<string>(),
  kind: Option.none<CreatableKind>(),
  directoryName: "project",
};

/** The preparation in the working directory, as `create` asks it; a refusal answered as its reason alone. */
const preparedHere = (w: TestWorld, wantsZone = true) =>
  prepareCreationRecord(
    { kind: "here" },
    GIVEN,
    { wantsZone },
    {
      ...w.how,
      ...judge,
    },
  ).pipe(Effect.provide(w.layer));

const prepared = (w: TestWorld, wantsZone = true) =>
  Effect.map(
    preparedHere(w, wantsZone),
    Either.mapLeft((answer) => answer.refused),
  );

const recordable = (w: TestWorld, wantsZone = true) =>
  Effect.map(
    prepared(w, wantsZone),
    (answer) => Either.getOrThrow(answer).recordable,
  );

const REQUEST: NewScript = {
  name: "my-script",
  kind: "standalone",
  pullZone: Option.some({ name: Option.none() }),
};

const record = (
  w: TestWorld,
  request: NewScript = REQUEST,
  wantsZone = Option.isSome(request.pullZone),
) =>
  Effect.gen(function* () {
    const gate = yield* recordable(w, wantsZone);
    return yield* recordCreatedHere(gate, request, w.says).pipe(
      Effect.provide(w.layer),
    );
  });

describe("prepareCreationRecord: refused before anything exists", () => {
  test("a refusal of the rule is answered as it is, and nothing is asked of the file or the directory", () =>
    runEffect(
      Effect.gen(function* () {
        for (const [given, expected] of [
          [
            { text: "takes\n[scripts]\nid=7" },
            { kind: "names-a-script", id: ScriptId.make(7) },
          ],
          [{ text: "broken" }, { kind: "unusable", why: "broken" }],
          [
            { link: `{"id":9}` },
            { kind: "linked-elsewhere", id: ScriptId.make(9), link: LINK },
          ],
        ] as const) {
          const w = world(given);
          expect(yield* prepared(w)).toEqual(Either.left(expected));
          expect(w.done).toEqual([]);
          expect(yield* w.scripts).toBe(0);
        }
      }),
    ));

  test("no file here: the service is asked whether the run's file can be made, and nothing is made", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const answer = Either.getOrThrow(yield* prepared(w));
        expect(CreationRecordable.is(answer.recordable)).toBe(true);
        expect(answer.recordable.target).toEqual({
          kind: "new",
          at: { kind: "here", path: PATH },
        });
        expect(answer.directory).toBe(ROOT);
        expect(w.done).toEqual(["creatableHere"]);
        expect([...w.files.keys()]).toEqual([ABOVE]);
      }),
    ));

  test("no file here, and a directory that takes none: cannot-create, with the system's code and the file that would be made", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        w.host.uncreatable = "EROFS";
        expect(yield* prepared(w)).toEqual(
          Either.left({ kind: "cannot-create", path: PATH, code: "EROFS" }),
        );
        expect(w.done).toEqual(["creatableHere"]);
      }),
    ));

  test("no file here, and an edit that gives no text for a new one: cannot-take, before anything is created", () =>
    runEffect(
      Effect.gen(function* () {
        for (const broken of [
          () => Option.none<string>(),
          () => {
            throw new Error("a defect of the edit");
          },
        ]) {
          const w = world({ how: { edit: broken } });
          expect(yield* prepared(w)).toEqual(
            Either.left({
              kind: "cannot-take",
              path: PATH,
              why: { kind: "edit" },
            }),
          );
        }
      }),
    ));

  test("a file the process may not write: cannot-take, with the system's code", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes" });
        w.files.set(PATH, { text: "takes", unwritable: "EACCES" });
        expect(yield* prepared(w)).toEqual(
          Either.left({
            kind: "cannot-take",
            path: PATH,
            why: { kind: "unavailable", code: "EACCES" },
          }),
        );
      }),
    ));

  test.each([
    ["a file with no section", "refuses"],
    ["a section with no id", "refuses\n[scripts]"],
  ])("%s that the edit cannot place the keys in: cannot-take, as an edit", (_name, text) =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text });
        expect(yield* prepared(w)).toEqual(
          Either.left({
            kind: "cannot-take",
            path: PATH,
            why: { kind: "edit" },
          }),
        );
        expect(w.done).toEqual(["writable"]);
      }),
    ));

  test("an edit that throws, and a reader that throws, are a text that does not take the keys", () =>
    runEffect(
      Effect.gen(function* () {
        const boom = () => {
          throw new Error("a defect of what was handed in");
        };
        for (const how of [{ edit: boom }, { keysIn: boom }]) {
          const w = world({ text: "takes\n[scripts]", how });
          expect(yield* prepared(w)).toEqual(
            Either.left({
              kind: "cannot-take",
              path: PATH,
              why: { kind: "edit" },
            }),
          );
        }
      }),
    ));

  test("whether the file may be written is asked first: an unwritable file whose text also refuses the edit is said as unwritable", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "refuses" });
        w.files.set(PATH, { text: "refuses", unwritable: "EROFS" });
        const answer = yield* prepared(w);
        expect(answer).toMatchObject(
          Either.left({ why: { kind: "unavailable", code: "EROFS" } }),
        );
      }),
    ));

  test("a project the module did not make is a defect here, before anything is read", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes" });
        const project = fetchedProject(
          ROOT,
          customTemplate("example-org/template", "standalone"),
        );
        // A copy has the fields and not the private mark: `spent` refuses it. It type-checks without a cast.
        const forged = Object.assign({}, project, { directory: ROOT });
        const exit = yield* Effect.exit(
          prepareCreationRecord(
            forged,
            GIVEN,
            { wantsZone: true },
            {
              ...w.how,
              ...judge,
            },
          ).pipe(Effect.provide(w.layer)),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(w.done).toEqual([]);
      }),
    ));

  test("the answer carries the name and the kind the rule gave, and the recordable cannot be changed", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "takes\n[scripts]\nname=theirs\ntype=middleware",
        });
        const answer = Either.getOrThrow(yield* prepared(w));
        expect(answer.name).toEqual({ value: "theirs", from: "section" });
        expect(answer.kind).toEqual(
          Option.some({ value: "middleware", from: "section" }),
        );
        const { recordable: gate } = answer;
        expect(Object.isFrozen(gate)).toBe(true);
        expect(Object.isFrozen(gate.target)).toBe(true);
        expect(Object.isFrozen(gate.kept)).toBe(true);
        expect(Object.isFrozen(gate.how)).toBe(true);
      }),
    ));
});

describe("prepareCreationRecord: the dry run holds exactly the keys this run would write", () => {
  /** The keys of every `written` the edit was handed. */
  const spied = (given: World, wantsZone: boolean) =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const w = world({
        ...given,
        how: {
          edit: (text, written) => {
            seen.push(
              keyLines(written)
                .map((line) => line.split("=")[0])
                .join(" "),
            );
            return edit(text, written);
          },
        },
      });
      const answer = yield* prepared(w, wantsZone);
      return { seen, answer };
    });

  const rows: ReadonlyArray<readonly [string, World, boolean, string]> = [
    ["no file, a zone asked for", {}, true, "id name type zone"],
    ["no file, no zone asked for", {}, false, "id name type"],
    ["a file with no section", { text: "takes" }, true, "id name type zone"],
    [
      "a file with no section, no zone asked for",
      { text: "takes" },
      false,
      "id name type",
    ],
    [
      "an empty section",
      { text: "takes\n[scripts]" },
      true,
      "id name type zone",
    ],
    [
      "a section that has a name",
      { text: "takes\n[scripts]\nname=theirs" },
      true,
      "id type zone",
    ],
    [
      "a section that has a type",
      { text: "takes\n[scripts]\ntype=middleware" },
      true,
      "id name zone",
    ],
    [
      "a section that has both, no zone asked for",
      { text: "takes\n[scripts]\nname=theirs\ntype=middleware" },
      false,
      "id",
    ],
    [
      "a section whose list has an entry: the zone is not this run's to write",
      { text: "takes\n[scripts]\nzone=4:" },
      true,
      "id name type",
    ],
  ];
  test.each(rows)("%s", (_name, given, wantsZone, keys) =>
    runEffect(
      Effect.gen(function* () {
        const { seen, answer } = yield* spied(given, wantsZone);
        expect(Either.isRight(answer)).toBe(true);
        expect(seen).toEqual([keys]);
      }),
    ));

  test("the stand-in is nobody's: an id of 1, and no zone's name", () =>
    runEffect(
      Effect.gen(function* () {
        const seen: CreationWritten[] = [];
        const w = world({
          text: "takes",
          how: {
            edit: (text, written) => {
              seen.push(written);
              return edit(text, written);
            },
          },
        });
        yield* prepared(w);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.id).toBe(ScriptId.make(1));
        expect(
          Option.flatMap(seen[0]?.zone ?? Option.none(), (z) => z.name),
        ).toEqual(Option.none());
      }),
    ));

  test("a file that can take the id and has no room for a zone is refused to a run that asks for one, and not to a run that asks for none", () =>
    runEffect(
      Effect.gen(function* () {
        const noRoomForZone: RecordCreated = (text, written) =>
          Option.isSome(written.zone) ? Option.none() : edit(text, written);
        const given = {
          text: "takes\n[scripts]",
          how: { edit: noRoomForZone },
        };
        expect(yield* prepared(world(given), true)).toEqual(
          Either.left({
            kind: "cannot-take",
            path: PATH,
            why: { kind: "edit" },
          }),
        );
        expect(Either.isRight(yield* prepared(world(given), false))).toBe(true);
      }),
    ));
});

describe("recordCreatedHere: each row", () => {
  test("no file here: the script is created as asked, the file is made with everything in one write, and the link beside it is removed", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ link: KIND_ONLY });
        const answer = yield* record(w);
        expect(w.asked).toEqual([REQUEST]);
        expect(yield* w.scripts).toBe(1);
        const zone = answer.script.pullZones[0];
        if (zone === undefined) throw new Error("no zone");
        expect(w.textHere()).toBe(
          `new\n[scripts]\nid=${answer.script.id}\nname=my-script\ntype=standalone\nzone=${zone.id}:my-script-zone`,
        );
        expect(w.done).toEqual(["creatableHere", "createHere"]);
        expect(w.heard).toEqual([
          "creating",
          "creating ended",
          "created my-script",
          `recorded my-script in the file ${PATH}`,
        ]);
        expect(answer).toMatchObject({
          path: PATH,
          wrote: "file",
          name: { kind: "written", value: "my-script" },
          type: { kind: "written", value: "standalone" },
          zone: {
            kind: "written",
            id: zone.id,
            name: Option.some("my-script-zone"),
          },
          link: { kind: "removed", path: LINK },
        });
        expect(w.links.read(LINK)).toBeUndefined();
        // The link above the working directory is not this file's: it stays.
        expect(w.links.read(LINK_ABOVE)?.content).toBe(KIND_ONLY);
        expect(w.files.get(ABOVE)?.text).toBe("above takes");
      }),
    ));

  test("a file with no section: the section is added in one rewrite, and the rest of the text stays", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\napp=site", link: "not json" });
        const answer = yield* record(w);
        const zone = answer.script.pullZones[0];
        expect(w.textHere()).toBe(
          `takes\napp=site\n[scripts]\nid=${answer.script.id}\nname=my-script\ntype=standalone\nzone=${zone?.id}:my-script-zone`,
        );
        expect(w.done).toEqual(["writable", "rewrite"]);
        expect(w.heard.at(-1)).toBe(
          `recorded my-script in the section ${PATH}`,
        );
        expect(answer).toMatchObject({
          wrote: "section",
          link: { kind: "removed", path: LINK },
        });
        expect(w.links.read(LINK)).toBeUndefined();
      }),
    ));

  test("a section with no id and no key: every key is written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\n[scripts]\nmain=x.js" });
        const answer = yield* record(w);
        const zone = answer.script.pullZones[0];
        expect(w.textHere()).toBe(
          `takes\n[scripts]\nmain=x.js\nid=${answer.script.id}\nname=my-script\ntype=standalone\nzone=${zone?.id}:my-script-zone`,
        );
        expect(answer.wrote).toBe("section");
        expect(w.done).toEqual(["writable", "rewrite"]);
      }),
    ));

  test("a section that has a name and a type: both are kept, each with the file's value and whether it differs from the script's", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "takes\n[scripts]\nname=theirs\ntype=middleware",
        });
        const answer = yield* record(w);
        expect(w.textHere()).toBe(
          `takes\n[scripts]\nname=theirs\ntype=middleware\nid=${answer.script.id}\nzone=${answer.script.pullZones[0]?.id}:my-script-zone`,
        );
        expect(answer.name).toEqual({
          kind: "kept",
          value: Either.getOrThrow(configuredNameFrom("theirs")),
          differs: true,
        });
        expect(answer.type).toEqual({
          kind: "kept",
          value: "middleware",
          differs: true,
        });
      }),
    ));

  test("control: kept values that are the script's do not differ", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "takes\n[scripts]\nname=my-script\ntype=standalone",
        });
        const answer = yield* record(w);
        expect(answer.name).toMatchObject({ kind: "kept", differs: false });
        expect(answer.type).toMatchObject({ kind: "kept", differs: false });
      }),
    ));

  test("a list that has entries: the script's zone is left out of the file, and answered as left", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\n[scripts]\nzone=4:" });
        const answer = yield* record(w);
        expect(w.textHere()).toBe(
          `takes\n[scripts]\nzone=4:\nid=${answer.script.id}\nname=my-script\ntype=standalone`,
        );
        const zone = answer.script.pullZones[0];
        expect<unknown>(answer.zone).toEqual({
          kind: "left",
          zone: { id: zone?.id, name: "my-script-zone" },
        });
      }),
    ));
});

describe("recordCreatedHere: the keys planned are an upper bound", () => {
  test("a script with no linked zone: the zone is dropped after the creation, and the rest is written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes\n[scripts]" });
        // A zone was planned (`wantsZone`), and the API answers a script that has none.
        const answer = yield* record(
          w,
          { ...REQUEST, pullZone: Option.none() },
          true,
        );
        expect(w.textHere()).toBe(
          `takes\n[scripts]\nid=${answer.script.id}\nname=my-script\ntype=standalone`,
        );
        expect(answer.zone).toEqual({ kind: "none" });
      }),
    ));

  test("a file that gained zones beside a script with no zone is not a file that changed: nothing was to be written there", () =>
    runEffect(
      Effect.gen(function* () {
        let files: Map<string, MemoryConfigFile> | undefined;
        const w = world({
          text: "takes\n[scripts]",
          create: (real) => (script) =>
            Effect.tap(real(script), () =>
              Effect.sync(
                () =>
                  void files?.set(PATH, { text: "takes\n[scripts]\nzone=4:" }),
              ),
            ),
        });
        files = w.files;
        const answer = yield* record(
          w,
          { ...REQUEST, pullZone: Option.none() },
          true,
        );
        expect(w.textHere()).toBe(
          `takes\n[scripts]\nzone=4:\nid=${answer.script.id}\nname=my-script\ntype=standalone`,
        );
      }),
    ));

  test("a name the section cannot hold is left out, said in the answer, and the rest is written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const hidden = "my\u200bscript";
        const answer = yield* record(w, { ...REQUEST, name: hidden });
        expect(w.asked[0]?.name).toBe(hidden);
        // The zone's name is made from the script's, so it cannot be written either: the zone is listed by its id alone.
        expect(w.textHere()).toBe(
          `new\n[scripts]\nid=${answer.script.id}\ntype=standalone\nzone=${answer.script.pullZones[0]?.id}:`,
        );
        expect(answer.name).toEqual({ kind: "left-out", asked: hidden });
      }),
    ));

  test("a zone whose name cannot be written is listed by its id alone", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const answer = yield* record(w, {
          ...REQUEST,
          pullZone: Option.some({ name: Option.some("zo\u202ene") }),
        });
        const zone = answer.script.pullZones[0];
        expect(zone?.name).toBe("zo\u202ene");
        expect(w.textHere()).toBe(
          `new\n[scripts]\nid=${answer.script.id}\nname=my-script\ntype=standalone\nzone=${zone?.id}:`,
        );
        expect<unknown>(answer.zone).toEqual({
          kind: "written",
          id: zone?.id,
          name: Option.none(),
        });
      }),
    ));

  test("no zone asked for, and the API answers one all the same: it is not written, and answered as not planned", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const answer = yield* record(w, REQUEST, false);
        expect(w.textHere()).toBe(
          `new\n[scripts]\nid=${answer.script.id}\nname=my-script\ntype=standalone`,
        );
        expect(answer.zone).toMatchObject({ kind: "not-planned" });
      }),
    ));
});

describe("recordCreatedHere: what of the API's answer reaches the file", () => {
  /** A repository that creates under the name asked and answers another spelling of it. */
  const answering =
    (name: string): NonNullable<World["create"]> =>
    (real) =>
    (script) =>
      Effect.map(real(script), (created) => ({ ...created, name }));

  test("a repository that answers another name than was asked: the name written is the one asked for", () =>
    runEffect(
      Effect.gen(function* () {
        const answered = 'My "Script"\n\u202e';
        const w = world({ create: answering(answered) });
        const answer = yield* record(w);
        expect(answer.script.name).toBe(answered);
        expect(w.textHere()).toContain("\nname=my-script\n");
        expect(w.textHere()).not.toContain("My");
        expect(answer.name).toEqual({
          kind: "written",
          value: Either.getOrThrow(configuredNameFrom("my-script")),
        });
        // What is said is the script's, as answered: the caller prints it escaped.
        expect(w.heard).toContain(`created ${answered}`);
      }),
    ));

  test("a kept name is compared with the name the API answered, not with the one asked for", () =>
    runEffect(
      Effect.gen(function* () {
        const same = world({
          text: "takes\n[scripts]\nname=Answered",
          create: answering("Answered"),
        });
        expect((yield* record(same)).name).toMatchObject({
          kind: "kept",
          differs: false,
        });
        const other = world({
          text: "takes\n[scripts]\nname=my-script",
          create: answering("Answered"),
        });
        expect((yield* record(other)).name).toMatchObject({
          kind: "kept",
          differs: true,
        });
      }),
    ));

  test("a kept type is compared with the kind that was asked for, not with the kind the API answered", () =>
    runEffect(
      Effect.gen(function* () {
        /** A repository that creates the kind asked and answers the other one. */
        const answeringKind =
          (kind: CreatableKind): NonNullable<World["create"]> =>
          (real) =>
          (script) =>
            Effect.map(real(script), (created) => ({ ...created, kind }));
        const text = "takes\n[scripts]\ntype=middleware";
        // Asked as the file has it, answered as another kind: the file's value is the kind asked for.
        const same = world({ text, create: answeringKind("standalone") });
        const agreed = yield* record(same, { ...REQUEST, kind: "middleware" });
        expect(agreed.script.kind).toBe("standalone");
        expect(agreed.type).toEqual({
          kind: "kept",
          value: "middleware",
          differs: false,
        });
        // Asked as another kind than the file has, answered as the file has it: the file's value is not the kind asked for.
        const other = world({ text, create: answeringKind("middleware") });
        const differing = yield* record(other, {
          ...REQUEST,
          kind: "standalone",
        });
        expect(differing.script.kind).toBe("middleware");
        expect(differing.type).toEqual({
          kind: "kept",
          value: "middleware",
          differs: true,
        });
      }),
    ));
});

describe("recordCreatedHere: it creates only with a recordable in hand", () => {
  test("a forged recordable creates nothing: a defect, before anything is asked of the API or the file", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes" });
        const genuine = yield* recordable(w);
        w.done.length = 0;
        // A plain copy of a genuine one: every field is there, and it is not one `prepareCreationRecord` made. `Object.assign` types the copy as the class, though the private field is not copied: the compiler does not see it, which is what the row is about.
        const forged: CreationRecordable = Object.assign({}, genuine);
        expect(CreationRecordable.is(forged)).toBe(false);
        const exit = yield* Effect.exit(
          recordCreatedHere(forged, REQUEST, w.says).pipe(
            Effect.provide(w.layer),
          ),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(w.asked).toEqual([]);
        expect(yield* w.scripts).toBe(0);
        expect(w.done).toEqual([]);
        expect(w.heard).toEqual([]);
        expect(w.textHere()).toBe("takes");
      }),
    ));

  test("a recordable cannot be made outside its preparation", () => {
    const construct = () =>
      Reflect.construct(CreationRecordable, [Symbol("CreationRecordable")]);
    expect(construct).toThrow("made by prepareCreationRecord");
  });

  test("a creation that fails: its failure is the answer, untouched, it is said, and nothing is written or made", () =>
    runEffect(
      Effect.gen(function* () {
        for (const failure of [
          new ApiUnreachable({ operation: "create" }),
          new ApiRejected({ operation: "create", status: 400, message: "no" }),
          new ScriptCreationUnread({ name: "my-script" }),
        ]) {
          for (const given of [{}, { text: "takes" }]) {
            const w = world({
              ...given,
              create: () => () => Effect.fail(failure),
            });
            const failed = yield* Effect.flip(record(w));
            expect(failed).toBe(failure);
            expect(w.heard).toEqual([
              "creating",
              "creating ended",
              `creation failed ${failure._tag}`,
            ]);
            expect(w.done.filter((call) => call !== "writable")).toEqual(
              given.text === undefined ? ["creatableHere"] : [],
            );
            expect(w.textHere()).toBe(given.text);
          }
        }
      }),
    ));
});

describe("recordCreatedHere: a write that fails after the creation", () => {
  /** A world in which `then` runs once the script exists and before anything is written. */
  const after = (
    given: World,
    then: (w: {
      files: Map<string, MemoryConfigFile>;
      host: TestWorld["host"];
    }) => void,
  ) => {
    const late: { w?: TestWorld } = {};
    const w = world({
      ...given,
      create: (real) => (script) =>
        Effect.tap(real(script), () =>
          Effect.sync(() => {
            if (late.w !== undefined) then(late.w);
          }),
        ),
    });
    late.w = w;
    return w;
  };
  const failed = (w: TestWorld) =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(record(w));
      if (!(failure instanceof NewScriptNotRecorded)) {
        throw new Error(`another failure: ${failure._tag}`);
      }
      return failure;
    });

  test("a file that appears where one was to be made: appeared, the file is as it appeared, and what was to be written is in the failure", () =>
    runEffect(
      Effect.gen(function* () {
        const w = after({ link: KIND_ONLY }, ({ files }) =>
          files.set(PATH, { text: "theirs" }),
        );
        const failure = yield* failed(w);
        expect(yield* w.scripts).toBe(1);
        expect(w.textHere()).toBe("theirs");
        expect(failure.reason).toEqual({ kind: "appeared" });
        expect(failure.path).toBe(PATH);
        expect(failure.scriptName).toBe("my-script");
        expect(failure.planned.row).toBe("new-file");
        expect(failure.planned.written).toMatchObject({
          id: failure.id,
          name: Option.some("my-script"),
          type: Option.some("standalone"),
          zone: Option.some({ name: Option.some("my-script-zone") }),
        });
        expect(w.heard).toEqual([
          "creating",
          "creating ended",
          "created my-script",
          "not recorded appeared",
        ]);
        // Nothing was recorded, so the link beside the file is left.
        expect(w.links.read(LINK)?.content).toBe(KIND_ONLY);
      }),
    ));

  test.each([
    ["the directory is gone", "ENOENT", { kind: "gone" }],
    [
      "the system refuses the new file",
      "ENOSPC",
      { kind: "unavailable", code: "ENOSPC" },
    ],
  ] as const)("a file to make, and %s", (_name, code, reason) =>
    runEffect(
      Effect.gen(function* () {
        const w = after({}, ({ host }) => {
          host.uncreatable = code;
        });
        const failure = yield* failed(w);
        expect(failure.reason).toEqual(reason);
        expect(failure.planned.row).toBe("new-file");
        expect(w.textHere()).toBeUndefined();
      }),
    ));

  test("a file that names a script by the time of the write: has-id, with the script found, and the file is left as it is", () =>
    runEffect(
      Effect.gen(function* () {
        for (const text of ["takes", "takes\n[scripts]"]) {
          const w = after({ text, link: KIND_ONLY }, ({ files }) =>
            files.set(PATH, { text: "takes\n[scripts]\nid=4242" }),
          );
          const failure = yield* failed(w);
          expect(failure.reason).toEqual({
            kind: "has-id",
            found: ScriptId.make(4242),
          });
          expect(failure.id).not.toBe(ScriptId.make(4242));
          expect(w.textHere()).toBe("takes\n[scripts]\nid=4242");
          expect(w.heard.at(-1)).toBe("not recorded has-id");
          // The link that was read beside the file stays: the script is not in the file.
          expect(w.links.read(LINK)?.content).toBe(KIND_ONLY);
        }
      }),
    ));

  const rows: ReadonlyArray<
    readonly [
      string,
      string,
      MemoryConfigFile | undefined,
      NewScriptNotRecorded["reason"],
      "add-section" | "fill-section",
    ]
  > = [
    [
      "a file that is gone",
      "takes",
      undefined,
      { kind: "gone" },
      "add-section",
    ],
    [
      "a file the system refuses by now",
      "takes\n[scripts]",
      { text: "takes\n[scripts]", unwritable: "EACCES" },
      { kind: "unavailable", code: "EACCES" },
      "fill-section",
    ],
    [
      "a file that gained a section, where one was to be added",
      "takes",
      { text: "takes\n[scripts]" },
      { kind: "changed", zones: Option.some(0) },
      "add-section",
    ],
    [
      "a section that gained a name, where one was to be written",
      "takes\n[scripts]",
      { text: "takes\n[scripts]\nname=theirs" },
      { kind: "changed", zones: Option.some(0) },
      "fill-section",
    ],
    [
      "a text the edit no longer places the keys in",
      "takes\n[scripts]",
      { text: "refuses\n[scripts]" },
      { kind: "changed", zones: Option.some(0) },
      "fill-section",
    ],
    [
      "a section whose list has an entry by now, where a zone was to be written: the failure says the list has one",
      "takes\n[scripts]",
      { text: "takes\n[scripts]\nzone=4:" },
      { kind: "changed", zones: Option.some(1) },
      "fill-section",
    ],
  ];
  // Each row has a link beside the file, read when the directory was judged: it is the link a write that is made removes (the control below), and a write that fails leaves it.
  test.each(rows)("%s", (_name, text, now, reason, row) =>
    runEffect(
      Effect.gen(function* () {
        const w = after({ text, link: KIND_ONLY }, ({ files }) => {
          if (now === undefined) files.delete(PATH);
          else files.set(PATH, now);
        });
        const failure = yield* failed(w);
        expect(failure.reason).toEqual(reason);
        expect(failure.planned.row).toBe(row);
        expect(failure.path).toBe(PATH);
        expect(w.textHere()).toBe(now?.text);
        expect(w.heard.at(-1)).toBe(`not recorded ${reason.kind}`);
        expect(w.links.read(LINK)?.content).toBe(KIND_ONLY);
      }),
    ));

  test("control: in the same two worlds a write that is made removes the link beside the file", () =>
    runEffect(
      Effect.gen(function* () {
        for (const text of ["takes", "takes\n[scripts]"]) {
          const w = after({ text, link: KIND_ONLY }, () => {});
          const answer = yield* record(w);
          expect(answer.link).toEqual({ kind: "removed", path: LINK });
          expect(w.links.read(LINK)).toBeUndefined();
        }
      }),
    ));

  test("the failure names the script as the API answered it, not as it was asked for", () =>
    runEffect(
      Effect.gen(function* () {
        const answered = 'My "Script"\n\u202e';
        const late: { w?: TestWorld } = {};
        const w = world({
          text: "takes",
          create: (real) => (script) =>
            Effect.map(real(script), (created) => {
              late.w?.files.delete(PATH);
              return { ...created, name: answered };
            }),
        });
        late.w = w;
        const failure = yield* failed(w);
        expect(failure.reason).toEqual({ kind: "gone" });
        expect(failure.scriptName).toBe(answered);
        // What was to be written is the name asked for.
        expect(failure.planned.written.name).toEqual(Option.some("my-script"));
      }),
    ));

  test("a file to make, and an edit that gives a text when the directory is judged and none at the write: not recorded, at the run's file's path, and no file is made of nothing", () =>
    runEffect(
      Effect.gen(function* () {
        // The real edit cannot do this: whether it places the keys does not depend on their values. This one is the test's, and gives a text for the stand-in alone.
        let asked = 0;
        const w = world({
          how: {
            edit: (text, written) => {
              asked += 1;
              return asked === 1 ? edit(text, written) : Option.none();
            },
          },
        });
        const failure = yield* failed(w);
        expect(asked).toBe(2);
        expect(failure.reason).toEqual({
          kind: "changed",
          zones: Option.none(),
        });
        expect(failure.path).toBe(PATH);
        expect(failure.planned.row).toBe("new-file");
        expect(yield* w.scripts).toBe(1);
        expect(w.done).toEqual(["creatableHere"]);
        expect(w.textHere()).toBeUndefined();
        expect(w.heard.at(-1)).toBe("not recorded changed");
      }),
    ));

  test("the failure names what was really to be written: a name left out and a zone with no writable name are not in it", () =>
    runEffect(
      Effect.gen(function* () {
        const w = after({}, ({ files }) => files.set(PATH, { text: "theirs" }));
        const failure = yield* Effect.flip(
          record(w, {
            name: "my\u200bscript",
            kind: "middleware",
            pullZone: Option.some({ name: Option.some("zo\u202ene") }),
          }),
        );
        if (!(failure instanceof NewScriptNotRecorded)) throw failure;
        expect(failure.planned.written).toMatchObject({
          name: Option.none(),
          type: Option.some("middleware"),
          zone: Option.some({ name: Option.none() }),
        });
      }),
    ));
});

describe("recordCreatedHere: what is said, and the link", () => {
  test("a notification that dies does not stop the write, nor the ones after it", () =>
    runEffect(
      Effect.gen(function* () {
        for (const given of [{}, { text: "takes" }, { link: KIND_ONLY }]) {
          const w = world(given);
          const heard: string[] = [];
          const answer = yield* recordCreatedHere(
            yield* recordable(w),
            REQUEST,
            {
              creating: Effect.void,
              created: () => {
                throw new Error("thrown when called");
              },
              creationFailed: () => Effect.void,
              recorded: () =>
                Effect.zipRight(
                  Effect.sync(() => void heard.push("recorded")),
                  Effect.die("a defect of the notification"),
                ),
              notRecorded: () => Effect.void,
            },
          ).pipe(Effect.provide(w.layer));
          expect(w.textHere()).toContain(`id=${answer.script.id}`);
          expect(heard).toEqual(["recorded"]);
          expect(answer.link).toEqual(
            "link" in given
              ? { kind: "removed", path: LINK }
              : { kind: "none-seen" },
          );
          if ("link" in given) expect(w.links.read(LINK)).toBeUndefined();
        }
      }),
    ));

  test("a notification of a failed write that dies does not hide the failure", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "takes" });
        const gate = yield* recordable(w);
        w.files.delete(PATH);
        const failure = yield* Effect.flip(
          recordCreatedHere(gate, REQUEST, {
            ...w.says,
            notRecorded: () => Effect.die("a defect of the notification"),
          }).pipe(Effect.provide(w.layer)),
        );
        expect(failure).toMatchObject({
          _tag: "NewScriptNotRecorded",
          reason: { kind: "gone" },
        });
      }),
    ));

  test("a notification of a failed creation that dies does not replace the creation's failure", () =>
    runEffect(
      Effect.gen(function* () {
        const refused = new ApiRejected({
          operation: "create",
          status: 400,
          message: "no",
        });
        for (const creationFailed of [
          () => Effect.die("a defect of the notification"),
          () => {
            throw new Error("thrown when called");
          },
        ]) {
          const w = world({ create: () => () => Effect.fail(refused) });
          const exit = yield* Effect.exit(
            recordCreatedHere(yield* recordable(w), REQUEST, {
              ...w.says,
              creationFailed,
            }).pipe(Effect.provide(w.layer)),
          );
          expect(exit).toEqual(Exit.fail(refused));
          expect(w.textHere()).toBeUndefined();
        }
      }),
    ));

  test("a link that cannot be removed is in the answer, and fails nothing", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ link: KIND_ONLY });
        w.refusals.remove = "EACCES";
        const answer = yield* record(w);
        expect(answer.link).toEqual({
          kind: "not-removed",
          path: LINK,
          reason: { kind: "unavailable", code: "EACCES" },
        });
        expect(w.textHere()).toContain(`id=${answer.script.id}`);
        expect(w.links.read(LINK)?.content).toBe(KIND_ONLY);
      }),
    ));

  test("no link was read beside the file: no removal is attempted, even where one would be refused, and a link written during the creation is left", () =>
    runEffect(
      Effect.gen(function* () {
        // A `.bunny` that is a symbolic link: a removal attempted there is refused, so an answer that names no refusal attempted none.
        const out = world();
        out.links.link(`${ROOT}/.bunny`, "/elsewhere");
        expect((yield* record(out)).link).toEqual({ kind: "none-seen" });
        // The control: a removal that is attempted there is refused.
        const made = Option.getOrThrow(yield* out.config.readHere());
        expect(
          yield* removeLinkBeside(made).pipe(Effect.provide(out.layer)),
        ).toEqual({
          removed: false,
          reason: { kind: "not-plain", why: "directory-link" },
        });

        // A link something else wrote while the script was being created was read by nobody: it stays.
        const written = `{"id":9}`;
        const raced: TestWorld = world({
          create: (real) => (script) =>
            Effect.tap(real(script), () =>
              Effect.sync(() => raced.links.write(LINK, written, 0o600)),
            ),
        });
        const answer = yield* record(raced);
        expect(answer.link).toEqual({ kind: "none-seen" });
        expect(raced.links.read(LINK)?.content).toBe(written);
        expect(raced.textHere()).toContain(`id=${answer.script.id}`);
      }),
    ));

  test("a link read above the working directory is not beside the file: nothing is removed here", () =>
    runEffect(
      Effect.gen(function* () {
        // The world's link is above the working directory, and none is beside: the nearest counts, and it is not beside the file to be made.
        const w = world();
        const gate = Either.getOrThrow(yield* prepared(w));
        expect(Option.map(gate.kind, (kind) => kind.from)).toEqual(
          Option.some("link"),
        );
        // A link put here meanwhile would be removed by an attempt: it stays.
        w.links.write(LINK, KIND_ONLY, 0o600);
        const answer = yield* recordCreatedHere(
          gate.recordable,
          REQUEST,
          w.says,
        ).pipe(Effect.provide(w.layer));
        expect(answer.link).toEqual({ kind: "none-seen" });
        expect(w.links.read(LINK)?.content).toBe(KIND_ONLY);
        expect(w.links.read(LINK_ABOVE)?.content).toBe(KIND_ONLY);
      }),
    ));

  test("the link is removed once the write is made and before the line of the write, which is told it was, and where it was", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ link: KIND_ONLY });
        const seen: Array<string | boolean | CreatedHere["link"] | undefined> =
          [];
        yield* recordCreatedHere(yield* recordable(w), REQUEST, {
          ...w.says,
          created: () =>
            Effect.sync(() => void seen.push(w.links.read(LINK)?.content)),
          recorded: (_script, file) =>
            Effect.sync(
              () =>
                void seen.push(
                  w.links.read(LINK)?.content,
                  w.textHere()?.includes("id=") ?? false,
                  file.link,
                ),
            ),
        }).pipe(Effect.provide(w.layer));
        expect(seen).toEqual([
          KIND_ONLY,
          undefined,
          true,
          { kind: "removed", path: LINK },
        ]);
        expect(w.links.read(LINK)).toBeUndefined();
      }),
    ));

  test("the line of the write is told no link was removed where none was read, and where one could not be removed", () =>
    runEffect(
      Effect.gen(function* () {
        const told: Array<CreatedHere["link"]> = [];
        const listen = (w: ReturnType<typeof world>): CreatedHereSaid => ({
          ...w.says,
          recorded: (_script, file) =>
            Effect.sync(() => void told.push(file.link)),
        });
        const none = world({ text: "takes" });
        yield* recordCreatedHere(
          yield* recordable(none),
          REQUEST,
          listen(none),
        ).pipe(Effect.provide(none.layer));
        const kept = world({ link: KIND_ONLY });
        kept.refusals.remove = "EACCES";
        const answer = yield* recordCreatedHere(
          yield* recordable(kept),
          REQUEST,
          listen(kept),
        ).pipe(Effect.provide(kept.layer));
        expect(answer.link.kind).toBe("not-removed");
        expect(told).toEqual([{ kind: "none-seen" }, answer.link]);
      }),
    ));
});

describe("recordCreatedHere: an interrupt does not cut it", () => {
  /** A creation held open until `release` is done, so that an interrupt can be sent while it is under way. */
  const held = (given: World, then?: World["create"]) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const w = world({
        ...given,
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

  test.each([
    ["a file to make", {}, "file"],
    ["a section to add", { text: "takes" }, "section"],
  ] as const)("interrupted while the creation is held open, %s: the script is created, the file written, both said and the link removed, and only then does the run end, interrupted", (_name, given, wrote) =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held({
          ...given,
          link: KIND_ONLY,
        });
        const before = w.textHere();
        const fiber = yield* Effect.fork(record(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        // The interrupt is pending, and the creation has not answered.
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        // Everything below is asserted after the fiber has ended.
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(yield* w.scripts).toBe(1);
        expect(w.textHere()).not.toBe(before);
        expect(w.textHere()).toMatch(/\[scripts\]\nid=\d+\nname=my-script/);
        expect(w.heard).toEqual([
          "creating",
          "creating ended",
          "created my-script",
          `recorded my-script in the ${wrote} ${PATH}`,
        ]);
        expect(w.links.read(LINK)).toBeUndefined();
      }),
    ));

  test("interrupted, and the creation then fails: its failure is said before the run ends", () =>
    runEffect(
      Effect.gen(function* () {
        const failure = new ApiUnreachable({ operation: "create" });
        const { w, started, release } = yield* held(
          {},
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
        expect(w.heard).toEqual([
          "creating",
          "creating ended",
          "creation failed ApiUnreachable",
        ]);
        expect(w.textHere()).toBeUndefined();
      }),
    ));

  test("interrupted, and the write then fails: that the script exists and was not recorded are both said", () =>
    runEffect(
      Effect.gen(function* () {
        const late: { files?: Map<string, MemoryConfigFile> } = {};
        const { w, started, release } = yield* held(
          {},
          (real) => (script) =>
            Effect.tap(real(script), () =>
              Effect.sync(() => void late.files?.set(PATH, { text: "theirs" })),
            ),
        );
        late.files = w.files;
        const fiber = yield* Effect.fork(record(w));
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(w.heard).toEqual([
          "creating",
          "creating ended",
          "created my-script",
          "not recorded appeared",
        ]);
        expect(w.textHere()).toBe("theirs");
      }),
    ));

  test("control: the same creation, not held by the use case, would be cut by the interrupt", () =>
    runEffect(
      Effect.gen(function* () {
        const { w, started, release } = yield* held({});
        const bare = Effect.flatMap(ScriptRepository, (repository) =>
          repository.create(REQUEST),
        ).pipe(Effect.provide(w.layer));
        const fiber = yield* Effect.fork(bare);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);
        expect(yield* w.scripts).toBe(0);
      }),
    ));
});

describe("prepareCreationRecord and recordCreatedHere: the run was given its configuration file, or init's project", () => {
  /** The named file: another name than `bunny.jsonc`, in the working directory. */
  const NAMED = `${ROOT}/scripts.jsonc`;
  const dies =
    (name: string) =>
    (..._given: ReadonlyArray<unknown>): Effect.Effect<never> =>
      Effect.dieMessage(`${name} was called`);
  const dying: ProjectDirectoryService = {
    locate: dies("ProjectDirectory.locate"),
    pathOf: () => {
      throw new Error("ProjectDirectory.pathOf was called");
    },
    read: dies("ProjectDirectory.read"),
    write: dies("ProjectDirectory.write"),
    readPlain: dies("ProjectDirectory.readPlain"),
    remove: dies("ProjectDirectory.remove"),
  };

  test("bound: no link counts and none is read", () =>
    runEffect(
      Effect.gen(function* () {
        // Unbound, a link beside the file naming a script refuses the creation; bound it is not read.
        const w = world({
          bound: NAMED,
          text: "takes",
          link: '{"id":7,"scriptType":1}',
        });
        const answer = yield* prepareCreationRecord(
          { kind: "here" },
          GIVEN,
          { wantsZone: false },
          { ...w.how, ...judge },
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
        );
        const gate = Either.getOrThrow(answer).recordable;
        expect(gate.target).toEqual({
          kind: "new",
          at: { kind: "here", path: NAMED },
        });
        expect(gate.linkBeside).toBe(false);
        const created = yield* recordCreatedHere(
          gate,
          { ...REQUEST, pullZone: Option.none() },
          w.says,
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
        );
        expect(created).toMatchObject({
          path: NAMED,
          wrote: "file",
          link: { kind: "none-seen" },
        });
        expect(w.links.read(LINK)?.content).toBe('{"id":7,"scriptType":1}');
        expect(w.textHere()).toBe("takes");
        // Unbound, the same world is refused for the link beside the file.
        const unbound = world({
          text: "takes\n[scripts]",
          link: '{"id":7,"scriptType":1}',
        });
        expect(yield* prepared(unbound, false)).toMatchObject(
          Either.left({ kind: "linked-elsewhere" }),
        );
      }),
    ));

  test("bound: an existing named file with a section and no id, beside a link naming another script: the link is not read, and nothing refuses or removes it", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ bound: NAMED, link: '{"id":7,"scriptType":1}' });
        w.files.set(NAMED, { text: "takes\n[scripts]" });
        const answer = yield* prepareCreationRecord(
          { kind: "here" },
          GIVEN,
          { wantsZone: false },
          { ...w.how, ...judge },
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
        );
        const gate = Either.getOrThrow(answer).recordable;
        expect(gate.target).toMatchObject({
          kind: "file",
          row: "fill-section",
          file: { path: NAMED },
        });
        expect(gate.linkBeside).toBe(false);
        expect(w.links.read(LINK)?.content).toBe('{"id":7,"scriptType":1}');
      }),
    ));

  test("bound: no file above", () =>
    runEffect(
      Effect.gen(function* () {
        const bound = Either.getOrThrow(
          yield* preparedHere(world({ bound: NAMED })),
        );
        expect(bound.above).toEqual(Option.none());
        const unbound = Either.getOrThrow(yield* preparedHere(world()));
        expect(unbound.above).toEqual(Option.some(ABOVE));
      }),
    ));

  test("init's step 9: an edit that gives no text for the project's new file names it by its bare name, at the preparation and at the write", () =>
    runEffect(
      Effect.gen(function* () {
        const project = fetchedProject(
          `${ROOT}/demo`,
          customTemplate("example-org/template", "standalone"),
        );
        const refusing = world({ how: { edit: () => Option.none() } });
        expect(
          yield* prepareCreationRecord(
            project,
            GIVEN,
            { wantsZone: false },
            { ...refusing.how, ...judge },
          ).pipe(Effect.provide(refusing.layer)),
        ).toMatchObject(
          Either.left({
            refused: {
              kind: "cannot-take",
              path: "bunny.jsonc",
              why: { kind: "edit" },
            },
          }),
        );
        // The stand-in's id is 1: a text for it, none for the real one.
        const late = world({
          how: {
            edit: (text, written) =>
              written.id === ScriptId.make(1)
                ? edit(text, written)
                : Option.none(),
          },
        });
        const gate = Either.getOrThrow(
          yield* prepareCreationRecord(
            project,
            GIVEN,
            { wantsZone: false },
            { ...late.how, ...judge },
          ).pipe(Effect.provide(late.layer)),
        ).recordable;
        const failure = yield* Effect.flip(
          recordCreatedHere(
            gate,
            { ...REQUEST, pullZone: Option.none() },
            late.says,
          ).pipe(Effect.provide(late.layer)),
        );
        expect(failure).toMatchObject({
          _tag: "NewScriptNotRecorded",
          path: "bunny.jsonc",
        });
      }),
    ));

  test("init's step 9 with the project's file absent: judged with creatableIn and made with createIn in the project's directory, never at the run's file", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world();
        const directory = `${ROOT}/demo`;
        const project = fetchedProject(
          directory,
          customTemplate("example-org/template", "standalone"),
        );
        const hereDies: ProjectConfigService = {
          ...w.config,
          creatableHere: dies("ProjectConfig.creatableHere"),
          createHere: dies("ProjectConfig.createHere"),
        };
        const answer = yield* prepareCreationRecord(
          project,
          GIVEN,
          { wantsZone: false },
          { ...w.how, ...judge },
        ).pipe(
          Effect.provideService(ProjectConfig, hereDies),
          Effect.provide(w.layer),
        );
        const gate = Either.getOrThrow(answer).recordable;
        expect(gate.target).toMatchObject({
          kind: "new",
          at: { kind: "project" },
        });
        const created = yield* recordCreatedHere(
          gate,
          { ...REQUEST, pullZone: Option.none() },
          w.says,
        ).pipe(
          Effect.provideService(ProjectConfig, hereDies),
          Effect.provide(w.layer),
        );
        expect(created.path).toBe(`${directory}/bunny.jsonc`);
        expect(w.done).toEqual(["creatableIn", "createIn"]);
        expect(w.files.get(`${directory}/bunny.jsonc`)?.text).toBe(
          `new\n[scripts]\nid=${created.script.id}\nname=my-script\ntype=standalone`,
        );
        expect(w.textHere()).toBeUndefined();
        // The control: the same world through the run's file makes it with createHere.
        const control = world();
        const made = yield* record(control, {
          ...REQUEST,
          pullZone: Option.none(),
        });
        expect(made.path).toBe(PATH);
        expect(control.done).toEqual(["creatableHere", "createHere"]);
      }),
    ));
});

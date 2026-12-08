import { describe, expect, test } from "bun:test";
import {
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
  type ProjectDirectoryService,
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
import { ScriptId } from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { ScriptLinkUnusable } from "../domain/link.ts";
import {
  type IdIn,
  type RecordId,
  type RemoveId,
  recordingChange,
  removalChange,
} from "../domain/recording.ts";
import {
  deleteScriptForgetting,
  forgetDeletedScript,
} from "./delete-script-forgetting.ts";
import {
  type ConfigurationRead,
  linkTextBeside,
  type MergeOutcome,
  projectScript,
} from "./project-script.ts";
import { recordChosenScript } from "./record-chosen-script.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: a text names a script by a line `id=<n>`, takes one when it holds the word `takes`, and gives it up unless it holds the word `holds`. The use cases know no format, only the functions they are handed.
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
const remove: RemoveId = (text, id) =>
  text.includes("holds")
    ? Option.none()
    : Option.some(text.replace(`\nid=${id}`, ""));

const ROOT = "/work/project";
const PATH = `${ROOT}/bunny.jsonc`;
const LINK = `${ROOT}/.bunny/script.json`;
const SEVEN = ScriptId.make(7);
const NINE = ScriptId.make(9);
const linkTo = (id: number) => `{"id":${id},"name":"n"}`;

interface World {
  readonly text?: string;
  readonly unwritable?: string;
  readonly link?: string;
  /** Done once the configuration was read and before anything is written. */
  readonly afterRead?: (files: Map<string, MemoryConfigFile>) => void;
  /** What a rewrite waits for before it starts. */
  readonly beforeRewrite?: Effect.Effect<void>;
  /** What the deletion request waits for before it answers. */
  readonly beforeDeleted?: Effect.Effect<void>;
  /** The run was given the configuration file, from another working directory (`ELSEWHERE`). */
  readonly bound?: boolean;
}

/** The working directory of a run given the configuration file. */
const ELSEWHERE = "/work/elsewhere";
const LINK_ELSEWHERE = `${ELSEWHERE}/.bunny/script.json`;

const world = (given: World = {}) => {
  const configs = new Map<string, MemoryConfigFile>([
    [
      PATH,
      {
        text: given.text ?? "takes",
        ...(given.unwritable === undefined
          ? {}
          : { unwritable: given.unwritable }),
      },
    ],
  ]);
  const cwd = given.bound === true ? ELSEWHERE : ROOT;
  const files = new MemoryFiles(cwd);
  if (given.link !== undefined) files.write(LINK, given.link, 0o600);
  const refusals: MemoryDirectoryRefusals = {};
  const held = memoryProjectConfig(configs, {
    cwd,
    ...(given.bound === true ? { config: PATH } : {}),
  });
  // What was done to the project's files, in order.
  const done: string[] = [];
  const config: ProjectConfigService = {
    ...held,
    rewrite: (file, change) =>
      Effect.zipRight(
        given.beforeRewrite ?? Effect.void,
        Effect.tap(held.rewrite(file, change), () =>
          Effect.sync(() => void done.push("rewrite")),
        ),
      ),
  };
  const directory = memoryProjectDirectory(files, refusals);
  const store = memoryStore(seededAccount());
  const repository = memoryScriptRepository(store);
  const layer = Layer.mergeAll(
    Layer.succeed(ProjectConfig, config),
    Layer.succeed(ProjectDirectory, {
      ...directory,
      remove: (root, name) =>
        Effect.tap(directory.remove(root, name), () =>
          Effect.sync(() => void done.push("remove")),
        ),
    }),
    Layer.succeed(ScriptRepository, {
      ...repository,
      delete: (id) =>
        Effect.zipRight(
          given.beforeDeleted ?? Effect.void,
          Effect.tap(repository.delete(id), () =>
            Effect.sync(() => void done.push("delete")),
          ),
        ),
    }),
  );
  const heard: MergeOutcome[] = [];
  const read = Effect.gen(function* () {
    const file = Option.getOrThrow(yield* held.read());
    given.afterRead?.(configs);
    const configuration: ConfigurationRead = {
      id: idIn(file.text),
      name: Option.none(),
      kind: Option.none(),
      main: Option.none(),
      file,
    };
    return configuration;
  });
  const text = () => configs.get(PATH)?.text;
  return { configs, files, refusals, layer, heard, read, text, done, store };
};

const resolved = (
  w: ReturnType<typeof world>,
  options: { given?: Option.Option<ScriptId>; merge?: boolean } = {},
) =>
  Effect.gen(function* () {
    const configuration = yield* w.read;
    return yield* projectScript(
      options.given ?? Option.none(),
      Option.some(configuration),
      { edit, idIn, merge: options.merge ?? true },
      {
        merged: (outcome, site) =>
          Effect.sync(() => {
            expect(site).toEqual({ path: PATH, link: LINK });
            w.heard.push(outcome);
          }),
      },
    );
  }).pipe(Effect.provide(w.layer));

describe("the rule of a recording, and of a removal", () => {
  test("an id found is never overwritten, the same one or another", () => {
    const change = recordingChange({ edit, idIn }, SEVEN);
    expect(change("takes\nid=7")).toEqual(
      Either.left({ kind: "has-id", found: SEVEN }),
    );
    expect(change("takes\nid=9")).toEqual(
      Either.left({ kind: "has-id", found: NINE }),
    );
    expect(change("takes")).toEqual(Either.right("takes\nid=7"));
    expect(change("refuses")).toEqual(Either.left({ kind: "changed" }));
  });

  test("what is handed in may throw: the text is left as it is", () => {
    const thrower = () => {
      throw new Error("no");
    };
    expect(recordingChange({ edit: thrower, idIn }, SEVEN)("takes")).toEqual(
      Either.left({ kind: "changed" }),
    );
    expect(recordingChange({ edit, idIn: thrower }, SEVEN)("takes")).toEqual(
      Either.left({ kind: "changed" }),
    );
    expect(
      removalChange({ remove: thrower, idIn }, SEVEN)("takes\nid=7"),
    ).toEqual(Either.left({ kind: "held" }));
    expect(removalChange({ remove, idIn: thrower }, SEVEN)("x")).toEqual(
      Either.left({ kind: "held" }),
    );
  });

  test("an id is taken out only of a text that names that script", () => {
    const change = removalChange({ remove, idIn }, SEVEN);
    expect(change("takes\nid=7")).toEqual(Either.right("takes"));
    expect(change("takes\nid=9")).toEqual(Either.left({ kind: "not-named" }));
    expect(change("takes")).toEqual(Either.left({ kind: "not-named" }));
    expect(change("holds\nid=7")).toEqual(Either.left({ kind: "held" }));
  });
});

describe("projectScript, in a project with a configuration", () => {
  effectTest("an id given: nothing of the link is read, nothing done", () =>
    Effect.gen(function* () {
      const w = world({ link: linkTo(7) });
      w.refusals.read = "EACCES";
      expect(yield* resolved(w, { given: Option.some(NINE) })).toMatchObject({
        _tag: "named",
        id: NINE,
        from: "argument",
        written: false,
      });
      expect(w.done).toEqual([]);
    }),
  );

  effectTest("the configuration's id: the link is not read", () =>
    Effect.gen(function* () {
      const w = world({ text: "takes\nid=9", link: linkTo(7) });
      w.refusals.read = "EACCES";
      expect(yield* resolved(w)).toMatchObject({
        id: NINE,
        from: "configuration",
        written: true,
      });
      expect(w.done).toEqual([]);
    }),
  );

  effectTest(
    "a link beside the file: the id is written, then the link removed, in that order, and said once",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7) });
        expect(yield* resolved(w)).toMatchObject({
          id: SEVEN,
          from: "merged",
          written: true,
        });
        expect(w.text()).toBe("takes\nid=7");
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.done).toEqual(["rewrite", "remove"]);
        expect(w.heard).toEqual([
          { kind: "merged", id: SEVEN, link: { removed: true } },
        ]);
      }),
  );

  effectTest(
    "with merge off: the link's script, and nothing done or said",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7) });
        expect(yield* resolved(w, { merge: false })).toMatchObject({
          id: SEVEN,
          from: "link",
          written: false,
        });
        expect(w.done).toEqual([]);
        expect(w.heard).toEqual([]);
        expect(w.text()).toBe("takes");
      }),
  );

  effectTest(
    "a write the system refuses: nothing is removed, the link's script is used",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7), unwritable: "EROFS" });
        expect(yield* resolved(w)).toMatchObject({
          id: SEVEN,
          from: "link",
          written: false,
        });
        expect(w.done).toEqual([]);
        expect(w.files.read(LINK)?.content).toBe(linkTo(7));
        expect(w.heard).toEqual([
          { kind: "write-failed", id: SEVEN, code: "EROFS" },
        ]);
      }),
  );

  effectTest("a text that does not take the id: nothing removed", () =>
    Effect.gen(function* () {
      const w = world({ text: "refuses", link: linkTo(7) });
      expect(yield* resolved(w)).toMatchObject({
        id: SEVEN,
        from: "link",
        written: false,
      });
      expect(w.done).toEqual(["rewrite"]);
      expect(w.files.read(LINK)?.content).toBe(linkTo(7));
      expect(w.heard).toEqual([{ kind: "not-placed", id: SEVEN }]);
    }),
  );

  effectTest(
    "the file names that script by then: not rewritten, the link removed",
    () =>
      Effect.gen(function* () {
        const w = world({
          link: linkTo(7),
          afterRead: (files) => files.set(PATH, { text: "takes\nid=7" }),
        });
        expect(yield* resolved(w)).toMatchObject({
          id: SEVEN,
          from: "merged",
          written: true,
        });
        expect(w.text()).toBe("takes\nid=7");
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.heard).toEqual([
          { kind: "already", id: SEVEN, link: { removed: true } },
        ]);
      }),
  );

  effectTest(
    "the file names another by then: its script is the one used, and the link is left",
    () =>
      Effect.gen(function* () {
        const w = world({
          link: linkTo(7),
          afterRead: (files) => files.set(PATH, { text: "takes\nid=9" }),
        });
        expect(yield* resolved(w)).toMatchObject({
          id: NINE,
          from: "configuration",
          written: true,
        });
        expect(w.text()).toBe("takes\nid=9");
        expect(w.files.read(LINK)?.content).toBe(linkTo(7));
        expect(w.heard).toEqual([{ kind: "other", id: SEVEN, found: NINE }]);
      }),
  );

  effectTest(
    "written and the link not removed: said with the system's code, the script still the merged one",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7) });
        w.refusals.remove = "EPERM";
        expect(yield* resolved(w)).toMatchObject({ from: "merged" });
        expect(w.heard).toEqual([
          {
            kind: "merged",
            id: SEVEN,
            link: {
              removed: false,
              reason: { kind: "unavailable", code: "EPERM" },
            },
          },
        ]);
      }),
  );

  effectTest(
    "a link the system will not read is a failure with both paths, never an absence; nothing is written",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7) });
        w.refusals.read = "EIO";
        expect(yield* Effect.flip(resolved(w))).toEqual(
          new ScriptLinkUnusable({
            path: PATH,
            link: LINK,
            reason: { kind: "unavailable", code: "EIO" },
          }),
        );
        expect(w.done).toEqual([]);
      }),
  );

  effectTest("no link: unnamed, to be remembered in the configuration", () =>
    Effect.gen(function* () {
      const w = world();
      const answer = yield* resolved(w);
      expect(answer._tag).toBe("unnamed");
      expect(
        answer._tag === "unnamed" &&
          answer.remember !== "here" &&
          answer.remember.configuration.file.path,
      ).toBe(PATH);
    }),
  );

  effectTest(
    "bound, no section: unnamed with links ignored; no link is read",
    () =>
      Effect.gen(function* () {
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
        const w = world({ bound: true, link: linkTo(7) });
        w.files.write(LINK_ELSEWHERE, linkTo(9), 0o600);
        const answer = yield* projectScript(
          Option.none(),
          Option.none<ConfigurationRead>(),
          { edit, idIn, merge: true },
          { merged: () => Effect.die("no merge is said") },
        ).pipe(
          Effect.provideService(ProjectDirectory, dying),
          Effect.provide(w.layer),
        );
        expect(answer).toEqual({
          _tag: "unnamed",
          remember: "here",
          creation: Option.none(),
          links: "ignored",
        });
        expect(w.done).toEqual([]);
      }),
  );

  effectTest(
    "bound, a section with no id and a link beside naming a script: unnamed with the configuration, no merge, file and link unchanged",
    () =>
      Effect.gen(function* () {
        const w = world({ bound: true, link: linkTo(7) });
        w.files.write(LINK_ELSEWHERE, linkTo(9), 0o600);
        const answer = yield* resolved(w);
        expect(answer).toMatchObject({ _tag: "unnamed", links: "ignored" });
        expect(
          answer._tag === "unnamed" &&
            answer.remember !== "here" &&
            answer.remember.configuration.file.path,
        ).toBe(PATH);
        expect(w.heard).toEqual([]);
        expect(w.done).toEqual([]);
        expect(w.text()).toBe("takes");
        expect(w.files.read(LINK)?.content).toBe(linkTo(7));
        expect(w.files.read(LINK_ELSEWHERE)?.content).toBe(linkTo(9));
      }),
  );

  effectTest(
    "unbound, a section with no id and no link: unnamed with links counted",
    () =>
      Effect.gen(function* () {
        const answer = yield* resolved(world());
        expect(answer).toMatchObject({ _tag: "unnamed", links: "counted" });
      }),
  );

  effectTest(
    "a notification that dies changes nothing of what is answered or done",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(7) });
        const configuration = yield* Effect.provide(w.read, w.layer);
        const answer = yield* projectScript(
          Option.none(),
          Option.some(configuration),
          { edit, idIn, merge: true },
          {
            merged: () => {
              throw new Error("the notification's own bug");
            },
          },
        ).pipe(Effect.provide(w.layer));
        expect(answer).toMatchObject({ id: SEVEN, from: "merged" });
        expect(w.done).toEqual(["rewrite", "remove"]);
      }),
  );

  effectTest(
    "an interrupt while the id is being written does not cut the merge: the link is removed and the outcome said",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          link: linkTo(7),
          beforeRewrite: Effect.zipRight(
            Deferred.succeed(started, undefined),
            Deferred.await(release),
          ),
        });
        const fiber = yield* Effect.fork(resolved(w));
        yield* Deferred.await(started);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Effect.yieldNow();
        // Nothing is done while the write has not answered.
        expect(w.done).toEqual([]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);
        expect(w.done).toEqual(["rewrite", "remove"]);
        expect(w.text()).toBe("takes\nid=7");
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.heard).toEqual([
          { kind: "merged", id: SEVEN, link: { removed: true } },
        ]);
      }),
  );
});

describe("linkTextBeside", () => {
  const beside = (w: ReturnType<typeof world>) =>
    Effect.gen(function* () {
      const { file } = yield* w.read;
      return yield* Effect.either(linkTextBeside(file));
    }).pipe(Effect.provide(w.layer));

  effectTest(
    "the text as it is, whatever it holds, with where the two files are; none when nothing is there",
    () =>
      Effect.gen(function* () {
        const site = { path: PATH, link: LINK };
        for (const text of [linkTo(7), "not json", ""]) {
          expect(yield* beside(world({ link: text }))).toEqual(
            Either.right(Option.some({ site, text: Option.some(text) })),
          );
        }
        expect(yield* beside(world())).toEqual(
          Either.right(Option.some({ site, text: Option.none() })),
        );
      }),
  );

  effectTest(
    "a link that is not a plain file, or that the system will not read, is a failure with the reason, never an absence",
    () =>
      Effect.gen(function* () {
        const linked = world();
        linked.files.write(`${ROOT}/kept.json`, linkTo(7));
        linked.files.link(LINK, `${ROOT}/kept.json`);
        expect(yield* beside(linked)).toEqual(
          Either.left(
            new ScriptLinkUnusable({
              path: PATH,
              link: LINK,
              reason: { kind: "not-plain", why: "link" },
            }),
          ),
        );
        const refused = world({ link: linkTo(7) });
        refused.refusals.read = "EACCES";
        expect(yield* beside(refused)).toEqual(
          Either.left(
            new ScriptLinkUnusable({
              path: PATH,
              link: LINK,
              reason: { kind: "unavailable", code: "EACCES" },
            }),
          ),
        );
      }),
  );

  effectTest(
    "a link above the configuration's directory is not looked at",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write("/work/.bunny/script.json", linkTo(7));
        expect(yield* beside(w)).toEqual(
          Either.right(
            Option.some({
              site: { path: PATH, link: LINK },
              text: Option.none(),
            }),
          ),
        );
      }),
  );
});

describe("recordChosenScript", () => {
  const chosen = (given: World) =>
    Effect.gen(function* () {
      const w = world(given);
      const configuration = yield* Effect.provide(w.read, w.layer);
      const outcome = yield* Effect.provide(
        recordChosenScript(configuration.file, SEVEN, { edit, idIn }),
        w.layer,
      );
      return { outcome, text: w.text() };
    });

  effectTest("each outcome, and what the file holds after", () =>
    Effect.gen(function* () {
      expect(yield* chosen({})).toEqual({
        outcome: { kind: "written" },
        text: "takes\nid=7",
      });
      expect(
        yield* chosen({
          afterRead: (files) => files.set(PATH, { text: "takes\nid=7" }),
        }),
      ).toEqual({ outcome: { kind: "already" }, text: "takes\nid=7" });
      expect(
        yield* chosen({
          afterRead: (files) => files.set(PATH, { text: "takes\nid=9" }),
        }),
      ).toEqual({
        outcome: { kind: "other", found: NINE },
        text: "takes\nid=9",
      });
      expect(yield* chosen({ text: "refuses" })).toEqual({
        outcome: { kind: "not-placed" },
        text: "refuses",
      });
      expect(yield* chosen({ unwritable: "EACCES" })).toEqual({
        outcome: { kind: "write-failed", code: "EACCES" },
        text: "takes",
      });
    }),
  );
});

describe("forgetDeletedScript", () => {
  const forgotten = (
    given: World,
    arrange?: (w: ReturnType<typeof world>) => void,
  ) =>
    Effect.gen(function* () {
      const w = world(given);
      arrange?.(w);
      const configuration = yield* Effect.provide(w.read, w.layer);
      const answer = yield* Effect.provide(
        forgetDeletedScript(SEVEN, configuration.file, { remove, idIn }),
        w.layer,
      );
      return { answer, w };
    });

  effectTest(
    "the file names the script: the id is taken out of the file that was read",
    () =>
      Effect.gen(function* () {
        const { answer, w } = yield* forgotten({ text: "takes\nid=7" });
        expect(answer).toEqual({
          path: PATH,
          linkPath: LINK,
          id: Option.some({ kind: "removed" }),
          link: Option.none(),
        });
        expect(w.text()).toBe("takes");
      }),
  );

  effectTest(
    "the file names another script, or none: nothing is taken out and nothing reported",
    () =>
      Effect.gen(function* () {
        for (const text of ["takes\nid=9", "takes"]) {
          const { answer, w } = yield* forgotten({ text, link: linkTo(9) });
          expect(answer.id).toEqual(Option.none());
          expect(answer.link).toEqual(Option.none());
          expect(w.text()).toBe(text);
          // A link to another script is left.
          expect(w.files.read(LINK)?.content).toBe(linkTo(9));
        }
      }),
  );

  effectTest(
    "an id that cannot be taken out alone is held, and the text stays",
    () =>
      Effect.gen(function* () {
        const { answer, w } = yield* forgotten({ text: "holds\nid=7" });
        expect(answer.id).toEqual(Option.some({ kind: "held" }));
        expect(w.text()).toBe("holds\nid=7");
      }),
  );

  effectTest(
    "a write the system refuses is reported with its code, for a file that named the script; for one that did not, nothing",
    () =>
      Effect.gen(function* () {
        const named = yield* forgotten({
          text: "takes\nid=7",
          unwritable: "EROFS",
        });
        expect(named.answer.id).toEqual(
          Option.some({ kind: "write-failed", code: "EROFS" }),
        );
        const other = yield* forgotten({
          text: "takes\nid=9",
          unwritable: "EROFS",
        });
        expect(other.answer.id).toEqual(Option.none());
      }),
  );

  effectTest(
    "what is handed in may throw where the write was refused: no defect once the script is gone, and the file is reported as one that may name it",
    () =>
      Effect.gen(function* () {
        const w = world({ text: "takes\nid=7", unwritable: "EROFS" });
        const configuration = yield* Effect.provide(w.read, w.layer);
        const answer = yield* Effect.provide(
          forgetDeletedScript(SEVEN, configuration.file, {
            remove,
            idIn: () => {
              throw new Error("the reader's own bug");
            },
          }),
          w.layer,
        );
        expect(answer.id).toEqual(
          Option.some({ kind: "write-failed", code: "EROFS" }),
        );
      }),
  );

  effectTest(
    "an id that is held, or a write that failed, does not stop the link from being removed",
    () =>
      Effect.gen(function* () {
        const held = yield* forgotten({ text: "holds\nid=7", link: linkTo(7) });
        expect(held.answer).toMatchObject({
          id: Option.some({ kind: "held" }),
          link: Option.some({ kind: "removed" }),
        });
        expect(held.w.files.read(LINK)).toBeUndefined();
        const refused = yield* forgotten({
          text: "takes\nid=7",
          unwritable: "EROFS",
          link: linkTo(7),
        });
        expect(refused.answer).toMatchObject({
          id: Option.some({ kind: "write-failed", code: "EROFS" }),
          link: Option.some({ kind: "removed" }),
        });
      }),
  );

  effectTest(
    "a link beside the file that names the script is removed, also when the file did not name it",
    () =>
      Effect.gen(function* () {
        const both = yield* forgotten({ text: "takes\nid=7", link: linkTo(7) });
        expect(both.answer.link).toEqual(Option.some({ kind: "removed" }));
        expect(both.w.files.read(LINK)).toBeUndefined();
        const linkOnly = yield* forgotten({ text: "takes", link: linkTo(7) });
        expect(linkOnly.answer).toMatchObject({
          id: Option.none(),
          link: Option.some({ kind: "removed" }),
        });
        expect(linkOnly.w.files.read(LINK)).toBeUndefined();
      }),
  );

  effectTest(
    "a link that names it and cannot be removed, and one that cannot be read: two different answers",
    () =>
      Effect.gen(function* () {
        const kept = yield* forgotten({ link: linkTo(7) }, (w) => {
          w.refusals.remove = "EPERM";
        });
        expect(kept.answer.link).toEqual(
          Option.some({
            kind: "not-removed",
            reason: { kind: "unavailable", code: "EPERM" },
          }),
        );
        const unread = yield* forgotten({ link: linkTo(7) }, (w) => {
          w.refusals.read = "EACCES";
        });
        expect(unread.answer.link).toEqual(
          Option.some({
            kind: "not-read",
            reason: { kind: "unavailable", code: "EACCES" },
          }),
        );
        const linked = yield* forgotten({}, (w) => {
          w.files.write(`${ROOT}/elsewhere.json`, linkTo(7));
          w.files.remove(LINK);
          w.files.link(LINK, `${ROOT}/elsewhere.json`);
        });
        expect(linked.answer.link).toEqual(
          Option.some({
            kind: "not-read",
            reason: { kind: "not-plain", why: "link" },
          }),
        );
        // What the link leads to is not touched.
        expect(linked.w.files.read(`${ROOT}/elsewhere.json`)?.content).toBe(
          linkTo(7),
        );
      }),
  );
});

describe("deleteScriptForgetting", () => {
  const ALPHA = ScriptId.make(1001);
  const run = (w: ReturnType<typeof world>, configured: boolean) =>
    Effect.gen(function* () {
      const configuration = yield* w.read;
      return yield* deleteScriptForgetting(
        ALPHA,
        configured ? Option.some(configuration.file) : Option.none(),
        { remove, idIn, deleting: Effect.void },
      );
    }).pipe(Effect.provide(w.layer));

  effectTest(
    "deleted, then forgotten, in that order; none without a configuration, where nothing of the project is touched",
    () =>
      Effect.gen(function* () {
        const w = world({ text: "takes\nid=1001", link: linkTo(1001) });
        const forgotten = yield* run(w, true);
        expect(Option.isSome(forgotten)).toBe(true);
        expect(w.done).toEqual(["delete", "rewrite", "remove"]);
        const bare = world({ text: "takes\nid=1001", link: linkTo(1001) });
        expect(yield* run(bare, false)).toEqual(Option.none());
        expect(bare.done).toEqual(["delete"]);
        expect(bare.text()).toBe("takes\nid=1001");
      }),
  );

  effectTest(
    "bound: the id is removed from the named file, and the link beside it naming the script is removed, with the same outcome as unbound",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: true,
          text: "takes\nid=1001",
          link: linkTo(1001),
        });
        w.files.write(LINK_ELSEWHERE, linkTo(1001), 0o600);
        const forgotten = yield* run(w, true);
        const unbound = world({ text: "takes\nid=1001", link: linkTo(1001) });
        expect(forgotten).toEqual(yield* run(unbound, true));
        expect(forgotten).toEqual(
          Option.some({
            path: PATH,
            linkPath: LINK,
            id: Option.some({ kind: "removed" }),
            link: Option.some({ kind: "removed" }),
          }),
        );
        expect(w.done).toEqual(["delete", "rewrite", "remove"]);
        expect(w.text()).toBe("takes");
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.files.read(LINK_ELSEWHERE)?.content).toBe(linkTo(1001));
      }),
  );

  effectTest("bound: a link in the working directory is not read", () =>
    Effect.gen(function* () {
      const w = world({ bound: true, text: "takes\nid=1001" });
      w.files.write(LINK_ELSEWHERE, linkTo(1001), 0o600);
      const forgotten = Option.getOrThrow(yield* run(w, true));
      expect(forgotten.link).toEqual(Option.none());
      expect(w.done).toEqual(["delete", "rewrite"]);
      expect(w.files.read(LINK_ELSEWHERE)?.content).toBe(linkTo(1001));
    }),
  );

  effectTest("a deletion that fails forgets nothing, and fails as it is", () =>
    Effect.gen(function* () {
      const w = world({ text: "takes\nid=1001" });
      const configuration = yield* Effect.provide(w.read, w.layer);
      const failure = yield* Effect.flip(
        deleteScriptForgetting(
          ScriptId.make(424242),
          Option.some(configuration.file),
          { remove, idIn, deleting: Effect.void },
        ).pipe(Effect.provide(w.layer)),
      );
      expect(failure._tag).toBe("ScriptNotFound");
      expect(w.done).toEqual([]);
      expect(w.text()).toBe("takes\nid=1001");
    }),
  );

  effectTest(
    "an interrupt during the request stops it, as it always did: nothing is deleted and nothing forgotten",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const w = world({
          text: "takes\nid=1001",
          beforeDeleted: Effect.zipRight(
            Deferred.succeed(started, undefined),
            Effect.never,
          ),
        });
        const fiber = yield* Effect.fork(run(w, true));
        yield* Deferred.await(started);
        const exit = yield* Fiber.interrupt(fiber);
        expect(Exit.isInterrupted(exit)).toBe(true);
        expect(w.done).toEqual([]);
        expect(w.text()).toBe("takes\nid=1001");
      }),
  );

  effectTest(
    "an interrupt once the deletion has answered does not cut the forgetting",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          text: "takes\nid=1001",
          link: linkTo(1001),
          beforeRewrite: Effect.zipRight(
            Deferred.succeed(started, undefined),
            Deferred.await(release),
          ),
        });
        const fiber = yield* Effect.fork(run(w, true));
        yield* Deferred.await(started);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Effect.yieldNow();
        expect(w.done).toEqual(["delete"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);
        expect(w.done).toEqual(["delete", "rewrite", "remove"]);
        expect(w.text()).toBe("takes");
        expect(w.files.read(LINK)).toBeUndefined();
      }),
  );
});

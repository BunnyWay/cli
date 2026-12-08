import { describe, expect, test } from "bun:test";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigFile,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  type Forgotten,
  ScriptRepository,
  type ScriptRepositoryService,
} from "@bunny.net/scripting";
import {
  memoryScriptRepository,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { scriptedPrompt } from "@/core/effect/testing/scripted-prompt.ts";
import {
  type DeleteArgs,
  deletedDocument,
  deleteProgram,
  forgottenLines,
  prepareDelete,
} from "./delete.ts";
import { printablePath } from "./project-config.ts";

/** `delete` in a project with a `scripts` section, on in-memory services: which script goes, and what the project's two files hold after. The snapshots pin the same from outside. */

const ROOT = "/work/project";
const FILE = `${ROOT}/bunny.jsonc`;
const LINK = `${ROOT}/.bunny/script.json`;
const section = (body: string) =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;
const NO_ID = section('{\n    "main": "dist/index.js"\n  }');
const withId = (id: number) =>
  section(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);
const HELD = section(
  `{\n    "id": ${SEEDED.gamma} /* kept */,\n    "main": "dist/index.js"\n  }`,
);
const linkTo = (id: number) => `{"id":${id},"name":"never-printed"}`;

interface World {
  readonly config?: string;
  readonly unwritable?: string;
  readonly link?: string;
  readonly loggedIn?: boolean;
  /** The file the run was given (`--config`), absolute, its text, and the text of the link beside it. */
  readonly bound?: { path: string; text?: string };
}

const world = (given: World = {}) => {
  const configs = new Map<string, MemoryConfigFile>();
  if (given.config !== undefined) {
    configs.set(FILE, {
      text: given.config,
      ...(given.unwritable === undefined
        ? {}
        : { unwritable: given.unwritable }),
    });
  }
  if (given.bound?.text !== undefined) {
    configs.set(given.bound.path, { text: given.bound.text });
  }
  const files = new MemoryFiles(ROOT);
  if (given.link !== undefined) files.write(LINK, given.link, 0o600);
  const refusals: MemoryDirectoryRefusals = {};
  const held = memoryScriptRepository(seededAccount());
  const requests: string[] = [];
  const repository: ScriptRepositoryService = {
    ...held,
    get: (id) =>
      Effect.zipRight(
        Effect.sync(() => void requests.push(`get ${id}`)),
        held.get(id),
      ),
    delete: (id) =>
      Effect.zipRight(
        Effect.sync(() => void requests.push(`delete ${id}`)),
        held.delete(id),
      ),
  };
  const output = capturedOutput();
  const progress = recordingProgress();
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, repository),
    Layer.succeed(
      ProjectConfig,
      memoryProjectConfig(configs, {
        cwd: ROOT,
        ...(given.bound === undefined ? {} : { config: given.bound.path }),
      }),
    ),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files, refusals)),
    Layer.succeed(Output, output.output),
    Layer.succeed(Prompt, scriptedPrompt([]).prompt),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Interactivity, {
      canPrompt: () => Effect.succeed(false),
      stdoutIsTerminal: () => Effect.succeed(false),
      stdinIsTerminal: () => Effect.succeed(false),
    }),
    Layer.succeed(ApiCredential, {
      account: Effect.succeed({
        credential:
          given.loggedIn === false
            ? Option.none()
            : Option.some(Redacted.make("a-test-key")),
        apiUrl: Option.none(),
        profile: "default",
      }),
    }),
  );
  return {
    configs,
    files,
    refusals,
    requests,
    output,
    progress,
    layer,
    text: () => configs.get(FILE)?.text,
    link: () => files.read(LINK)?.content,
  };
};

const run = (w: ReturnType<typeof world>, args: DeleteArgs = {}) =>
  Effect.gen(function* () {
    const prepared = yield* prepareDelete({
      force: true,
      output: "json",
      ...args,
    });
    if (prepared === Declined) throw new Error("declined");
    return yield* deleteProgram(prepared);
  }).pipe(Effect.provide(w.layer));

describe("delete, in a project whose bunny.jsonc has a scripts section", () => {
  effectTest(
    "no id given: the section's script is deleted, and its id taken out of the file; a link to another script is left",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: withId(SEEDED.gamma),
          link: linkTo(SEEDED.delta),
        });
        const deleted = yield* run(w);
        expect(w.requests).toEqual([
          `get ${SEEDED.gamma}`,
          `delete ${SEEDED.gamma}`,
        ]);
        expect(w.text()).toBe(NO_ID);
        expect(w.link()).toBe(linkTo(SEEDED.delta));
        // The step is shown over the request, and is gone when the program ends.
        expect(
          w.progress
            .events()
            .filter((event) => event.event === "started")
            .map((event) => event.label),
        ).toEqual(["Fetching Edge Script...", "Deleting Edge Script..."]);
        expect(w.progress.running()).toBe(0);
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          configFile: "bunny.jsonc",
          idRemoved: true,
        });
      }),
  );

  effectTest(
    "an id given that is neither file's: that script is deleted and nothing of the project is touched, and the document says nothing of it",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: withId(SEEDED.gamma),
          link: linkTo(SEEDED.delta),
        });
        const deleted = yield* run(w, { id: SEEDED.alpha });
        expect(w.requests).toEqual([
          `get ${SEEDED.alpha}`,
          `delete ${SEEDED.alpha}`,
        ]);
        expect(w.text()).toBe(withId(SEEDED.gamma));
        expect(w.link()).toBe(linkTo(SEEDED.delta));
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.alpha,
          deleted: true,
        });
        expect(Option.map(deleted.forgotten, forgottenLines)).toEqual(
          Option.some([]),
        );
      }),
  );

  effectTest(
    "an id given that is the section's: its id is taken out all the same",
    () =>
      Effect.gen(function* () {
        const w = world({ config: withId(SEEDED.gamma) });
        yield* run(w, { id: SEEDED.gamma });
        expect(w.text()).toBe(NO_ID);
      }),
  );

  effectTest(
    "no id in the section and a link beside it: the link's script is deleted, the id is never written into the file, and the link is removed after",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        const deleted = yield* run(w);
        expect(w.requests).toEqual([
          `get ${SEEDED.gamma}`,
          `delete ${SEEDED.gamma}`,
        ]);
        expect(w.text()).toBe(NO_ID);
        expect(w.link()).toBeUndefined();
        // Nothing is said while it runs: never that an id was written.
        expect(w.output.lines()).toEqual([]);
        expect(Option.map(deleted.forgotten, forgottenLines)).toEqual(
          Option.some([["success", "Removed .bunny/script.json."]]),
        );
        // The file did not name the script: the document says nothing of the file, and says the link is gone.
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          linkFile: ".bunny/script.json",
          linkRemoved: true,
        });
      }),
  );

  effectTest(
    "the link's id typed, beside a section with no id: the link is removed too, so that no later command merges a script that is gone",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        yield* run(w, { id: SEEDED.gamma });
        expect(w.link()).toBeUndefined();
        expect(w.text()).toBe(NO_ID);
      }),
  );

  effectTest(
    "the id held in the file and a link that names the script: the link is removed all the same, and the document has both pairs",
    () =>
      Effect.gen(function* () {
        const w = world({ config: HELD, link: linkTo(SEEDED.gamma) });
        const deleted = yield* run(w);
        expect(w.text()).toBe(HELD);
        expect(w.link()).toBeUndefined();
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          configFile: "bunny.jsonc",
          idRemoved: false,
          idNotRemoved: "held",
          linkFile: ".bunny/script.json",
          linkRemoved: true,
        });
        const refused = world({
          config: withId(SEEDED.gamma),
          unwritable: "EROFS",
          link: linkTo(SEEDED.gamma),
        });
        yield* run(refused);
        expect(refused.link()).toBeUndefined();
      }),
  );

  effectTest("the section and the link both name it: both forget it", () =>
    Effect.gen(function* () {
      const w = world({
        config: withId(SEEDED.gamma),
        link: linkTo(SEEDED.gamma),
      });
      const deleted = yield* run(w);
      expect(w.text()).toBe(NO_ID);
      expect(w.link()).toBeUndefined();
      expect(Option.map(deleted.forgotten, forgottenLines)).toEqual(
        Option.some([
          ["success", "Removed scripts.id from bunny.jsonc."],
          ["success", "Removed .bunny/script.json."],
        ]),
      );
    }),
  );

  effectTest(
    "an id that cannot be taken out, and a file that cannot be written: the script is deleted, the file is as it was, and the document says the id is still there",
    () =>
      Effect.gen(function* () {
        const held = world({ config: HELD });
        const first = yield* run(held);
        expect(held.requests).toContain(`delete ${SEEDED.gamma}`);
        expect(held.text()).toBe(HELD);
        expect(deletedDocument(first)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          configFile: "bunny.jsonc",
          idRemoved: false,
          idNotRemoved: "held",
        });
        expect(Option.map(first.forgotten, forgottenLines)).toEqual(
          Option.some([
            [
              "warn",
              "bunny.jsonc still names the deleted script. Remove scripts.id from it.",
            ],
          ]),
        );
        const refused = world({
          config: withId(SEEDED.gamma),
          unwritable: "EROFS",
        });
        const second = yield* run(refused);
        expect(refused.requests).toContain(`delete ${SEEDED.gamma}`);
        expect(deletedDocument(second)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          configFile: "bunny.jsonc",
          idRemoved: false,
          idNotRemoved: "write-failed",
          idNotRemovedCode: "EROFS",
        });
        expect(Option.map(second.forgotten, forgottenLines)).toEqual(
          Option.some([
            [
              "warn",
              "bunny.jsonc could not be rewritten (EROFS); it may still name the deleted script. Check it.",
            ],
          ]),
        );
      }),
  );

  effectTest(
    "a link the system will not read: with no id anywhere else the command stops before anything is deleted; after a typed id was deleted, a warning that does not claim the link names the script",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        w.refusals.read = "EACCES";
        const failure = yield* Effect.flip(run(w));
        expect(failure).toMatchObject({
          _tag: "ScriptLinkUnusable",
          link: ".bunny/script.json",
          reason: { kind: "unavailable", code: "EACCES" },
        });
        expect(w.requests).toEqual([]);
        const deleted = yield* run(w, { id: SEEDED.gamma });
        expect(w.requests).toContain(`delete ${SEEDED.gamma}`);
        // The document, whole: the file did not name the script, and the link was not read, so whether it names the script is not known.
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          linkFile: ".bunny/script.json",
          linkRemoved: false,
          linkNotRemoved: "not-read",
          linkNotRemovedReason: "EACCES",
        });
        expect(Option.map(deleted.forgotten, forgottenLines)).toEqual(
          Option.some([
            [
              "warn",
              ".bunny/script.json was not read (EACCES); if it names the deleted script, remove it.",
            ],
          ]),
        );
      }),
  );

  effectTest(
    "a link that names the script and cannot be removed: said as one that still names it",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        w.refusals.remove = "EPERM";
        const deleted = yield* run(w);
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
          linkFile: ".bunny/script.json",
          linkRemoved: false,
          linkNotRemoved: "not-removed",
          linkNotRemovedReason: "EPERM",
        });
        expect(Option.map(deleted.forgotten, forgottenLines)).toEqual(
          Option.some([
            [
              "warn",
              ".bunny/script.json still names the deleted script and could not be removed (EPERM). Remove it.",
            ],
          ]),
        );
      }),
  );

  effectTest(
    "nothing names a script: ScriptsIdMissing, before the login, and nothing is asked of the API",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, loggedIn: false });
        expect(yield* Effect.flip(run(w))).toMatchObject({
          _tag: "ScriptsIdMissing",
          path: "bunny.jsonc",
          argument: "positional",
        });
        expect(w.requests).toEqual([]);
      }),
  );

  effectTest(
    "logged out beside a link: the login fails, and neither file was written",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          link: linkTo(SEEDED.gamma),
          loggedIn: false,
        });
        expect((yield* Effect.flip(run(w)))._tag).toBe("NotLoggedIn");
        expect(w.text()).toBe(NO_ID);
        expect(w.link()).toBe(linkTo(SEEDED.gamma));
      }),
  );

  effectTest(
    "a broken file: with no id typed it is what fails, before the login; with an id typed it is passed over, that script is deleted and the file is left as it is",
    () =>
      Effect.gen(function* () {
        const BROKEN = '{\n  "scripts": \n';
        const loggedOut = world({ config: BROKEN, loggedIn: false });
        expect((yield* Effect.flip(run(loggedOut)))._tag).toBe(
          "ScriptsConfigInvalid",
        );
        const w = world({ config: BROKEN, link: linkTo(SEEDED.gamma) });
        const deleted = yield* run(w, { id: SEEDED.gamma });
        expect(w.requests).toEqual([
          `get ${SEEDED.gamma}`,
          `delete ${SEEDED.gamma}`,
        ]);
        expect(w.text()).toBe(BROKEN);
        // As in a project with no configuration: nothing of the project is touched, the link included.
        expect(w.link()).toBe(linkTo(SEEDED.gamma));
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
        });
      }),
  );

  effectTest(
    "the section's script does not exist: the failure says which file names it, and nothing is deleted",
    () =>
      Effect.gen(function* () {
        const w = world({ config: withId(SEEDED.missing) });
        expect(yield* Effect.flip(run(w))).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: "bunny.jsonc",
        });
        expect(w.requests).toEqual([`get ${SEEDED.missing}`]);
        expect(w.text()).toBe(withId(SEEDED.missing));
      }),
  );
});

describe("delete, in a project with no scripts section", () => {
  effectTest(
    "the linked script is deleted, the link stays as it always did, and the document has its two keys",
    () =>
      Effect.gen(function* () {
        const w = world({ link: linkTo(SEEDED.gamma) });
        const deleted = yield* run(w);
        expect(w.requests).toContain(`delete ${SEEDED.gamma}`);
        expect(w.link()).toBe(linkTo(SEEDED.gamma));
        expect(deleted.forgotten).toEqual(Option.none());
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.gamma,
          deleted: true,
        });
      }),
  );

  effectTest("nothing names a script: NoLinkedScript, as ever", () =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run(world())))._tag).toBe("NoLinkedScript");
    }),
  );
});

describe("the document's codes", () => {
  const script = seededAccount().scripts[0];
  if (script === undefined) throw new Error("the seeded account is empty");
  const documentWith = (code: string) =>
    deletedDocument({
      script,
      forgotten: Option.some({
        path: "bunny.jsonc",
        linkPath: ".bunny/script.json",
        id: Option.some({ kind: "write-failed", code }),
        link: Option.some({
          kind: "not-removed",
          reason: { kind: "unavailable", code },
        }),
      }),
    });

  test.each([
    ["EACCES", "EACCES"],
    ["E2BIG", "E2BIG"],
    ["eacces", "UNKNOWN"],
    ["", "UNKNOWN"],
    ["E", "UNKNOWN"],
    ["ENO ENT", "UNKNOWN"],
    ["ENOENT\nforged: true", "UNKNOWN"],
    ["ACCES", "UNKNOWN"],
    [`E${"A".repeat(32)}`, "UNKNOWN"],
    [`E${"A".repeat(31)}`, `E${"A".repeat(31)}`],
  ])("a code %p is printed as %p, in both keys", (code, printed) => {
    expect(documentWith(code)).toMatchObject({
      idNotRemoved: "write-failed",
      idNotRemovedCode: printed,
      linkNotRemoved: "not-removed",
      linkNotRemovedReason: printed,
    });
  });
});

describe("the lines about the project's files", () => {
  const forgotten = (
    id: Forgotten["id"],
    link: Forgotten["link"],
  ): Forgotten => ({
    path: "../bunny.jsonc",
    linkPath: "../.bunny/script.json",
    id,
    link,
  });

  test("every sentence, with both paths as the person reads them", () => {
    expect(
      forgottenLines(
        forgotten(
          Option.some({ kind: "removed" }),
          Option.some({
            kind: "not-read",
            reason: { kind: "not-plain", why: "link" },
          }),
        ),
      ),
    ).toEqual([
      ["success", "Removed scripts.id from ../bunny.jsonc."],
      [
        "warn",
        "../.bunny/script.json was not read (it is a symbolic link); if it names the deleted script, remove it.",
      ],
    ]);
    expect(forgottenLines(forgotten(Option.none(), Option.none()))).toEqual([]);
  });
});

describe("delete, for a run given its file", () => {
  const SHOWN = "apps/my api/x.jsonc";
  const NAMED_LINK = `${ROOT}/apps/my api/.bunny/script.json`;

  effectTest(
    "bound, a named file that names no script: ConfigNamesNoScript with nothing to create, and the link in the working directory is not read",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: {
            path: `${ROOT}/${SHOWN}`,
            text: '{ "version": "2026-05-11", "apps": {} }',
          },
          link: linkTo(SEEDED.alpha),
        });
        const failure = yield* Effect.flip(run(w));
        expect(failure).toMatchObject({
          _tag: "ConfigNamesNoScript",
          path: SHOWN,
          argument: "positional",
        });
        expect(w.requests).toEqual([]);
        expect(w.link()).toBe(linkTo(SEEDED.alpha));
      }),
  );

  effectTest(
    "bound: the id is taken out of the named file, the link beside it naming the script is removed, and the working directory's is not read",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: { path: `${ROOT}/${SHOWN}`, text: withId(SEEDED.alpha) },
          link: linkTo(SEEDED.alpha),
        });
        w.files.write(NAMED_LINK, linkTo(SEEDED.alpha), 0o600);
        const deleted = yield* run(w);
        expect(deletedDocument(deleted)).toEqual({
          id: SEEDED.alpha,
          deleted: true,
          configFile: SHOWN,
          idRemoved: true,
          linkFile: "apps/my api/.bunny/script.json",
          linkRemoved: true,
        });
        expect(w.files.read(NAMED_LINK)).toBeUndefined();
        expect(w.link()).toBe(linkTo(SEEDED.alpha));
      }),
  );

  /** A bound run that removes the id and the link beside the named file, in a directory of that name. */
  const deletedIn = (directory: string) =>
    Effect.gen(function* () {
      const w = world({
        bound: {
          path: `${ROOT}/${directory}/x.jsonc`,
          text: withId(SEEDED.alpha),
        },
      });
      w.files.write(
        `${ROOT}/${directory}/.bunny/script.json`,
        linkTo(SEEDED.alpha),
        0o600,
      );
      return yield* run(w);
    });

  effectTest(
    "bound: the lines about the removed records escape a path given with a character that is not seen; the document keeps it unescaped",
    () =>
      Effect.gen(function* () {
        const deleted = yield* deletedIn("apps/a\u200bb");
        expect(deleted.lines).toEqual([
          ["success", 'Removed scripts.id from "apps/a\\u{200b}b/x.jsonc".'],
          ["success", 'Removed "apps/a\\u{200b}b/.bunny/script.json".'],
        ]);
        expect(deletedDocument(deleted)).toMatchObject({
          configFile: "apps/a\u200bb/x.jsonc",
          linkFile: "apps/a\u200bb/.bunny/script.json",
        });
      }),
  );

  effectTest(
    "bound: an escape sequence and a right-to-left override in the path given reach the lines escaped, never raw",
    () =>
      Effect.gen(function* () {
        const deleted = yield* deletedIn("apps/d\u001b[31m\u202e");
        const text = deleted.lines.map(([, line]) => line).join("\n");
        expect(text).toContain("Removed scripts.id from ");
        expect(
          [...text].filter(
            (character) => character === "\u001b" || character === "\u202e",
          ),
        ).toEqual([]);
        expect(text).toContain(printablePath("apps/d\u001b[31m\u202e/x.jsonc"));
      }),
  );

  effectTest("unbound: the lines name the files as found, as before", () =>
    Effect.gen(function* () {
      const w = world({
        config: withId(SEEDED.alpha),
        link: linkTo(SEEDED.alpha),
      });
      const deleted = yield* run(w);
      expect(deleted.lines).toEqual([
        ["success", "Removed scripts.id from bunny.jsonc."],
        ["success", "Removed .bunny/script.json."],
      ]);
    }),
  );
});

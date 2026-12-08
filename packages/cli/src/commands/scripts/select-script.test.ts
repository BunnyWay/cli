import { describe, expect } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  Progress,
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
  type ProjectDirectoryService,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigFile,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  type Script,
  ScriptRepository,
  type ScriptRepositoryService,
  type ScriptSummary,
} from "@bunny.net/scripting";
import {
  type MemoryAccount,
  memoryScriptRepository,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Exit, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { liveProjectConfig } from "@/core/effect/host/project-config.ts";
import { liveProjectDirectory } from "@/core/effect/host/project-directory.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import {
  offerLink,
  type SelectedScript,
  selectScript,
} from "./select-script.ts";

/** Each branch of the selector and of the link offer, counted by the reads it makes and the prompts it opens. The snapshots pin the same paths from outside, with their wording. */

interface World {
  readonly account?: MemoryAccount;
  readonly files?: MemoryFiles;
  /** The answers, given the scripts the picker will offer: a pick is one of them, by identity. */
  readonly answers?: (
    listed: ReadonlyArray<ScriptSummary>,
  ) => ReadonlyArray<ScriptedAnswer>;
  readonly loggedIn?: boolean;
  /** The `bunny.jsonc` files, by absolute path. None: a project with no configuration. */
  readonly configs?: Map<string, MemoryConfigFile>;
  /** The system's code for refusing to make a `bunny.jsonc` in the working directory, asked on every call. */
  readonly uncreatable?: () => string | undefined;
  /** Run as the offer's question is asked, before it is answered. */
  readonly whenAsked?: (configs: Map<string, MemoryConfigFile>) => void;
  /** What the API answers in place of the script read. */
  readonly answered?: (script: Script) => Script;
  /** The file the run was given (`--config`), absolute. */
  readonly config?: string;
}

const world = (options: World = {}) => {
  const reads: string[] = [];
  const held = memoryScriptRepository(options.account ?? seededAccount());
  const listed = Effect.runSync(Effect.orDie(held.list));
  const repository: ScriptRepositoryService = {
    list: Effect.as(
      Effect.sync(() => void reads.push("list")),
      listed,
    ),
    get: (id) =>
      Effect.zipRight(
        Effect.sync(() => void reads.push(`get ${id}`)),
        Effect.map(held.get(id), options.answered ?? ((script) => script)),
      ),
    create: held.create,
    delete: held.delete,
  };
  const files = options.files ?? new MemoryFiles("/work/project");
  const configs = options.configs ?? new Map<string, MemoryConfigFile>();
  const prompt = scriptedPrompt(options.answers?.(listed) ?? []);
  const output = capturedOutput();
  const progress = recordingProgress();
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, repository),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files)),
    Layer.succeed(
      ProjectConfig,
      memoryProjectConfig(configs, {
        cwd: files.cwd,
        uncreatable: options.uncreatable ?? (() => undefined),
        ...(options.config === undefined ? {} : { config: options.config }),
      }),
    ),
    Layer.succeed(Prompt, {
      ...prompt.prompt,
      offer: (question) =>
        Effect.zipRight(
          Effect.sync(() => options.whenAsked?.(configs)),
          prompt.prompt.offer(question),
        ),
    }),
    Layer.succeed(Output, output.output),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(ApiCredential, {
      account: Effect.succeed({
        credential:
          options.loggedIn === false
            ? Option.none()
            : Option.some(Redacted.make("a-test-key")),
        apiUrl: Option.none(),
        profile: "default",
      }),
    }),
  );
  return { reads, files, configs, prompt, output, progress, layer };
};

const LINKED = '{"id":1002,"name":"beta-middleware","scriptType":2}';

describe("selectScript", () => {
  effectTest(
    "an id given is read once, not picked, under a progress step",
    () =>
      Effect.gen(function* () {
        const w = world();
        const selected = yield* Effect.provide(
          selectScript({ id: SEEDED.alpha, output: "text" }),
          w.layer,
        );
        expect(selected.script.id).toBe(SEEDED.alpha);
        expect(selected.picked).toEqual(Option.none());
        expect(w.reads).toEqual([`get ${SEEDED.alpha}`]);
        expect(w.progress.events().map((event) => event.label)).toEqual([
          "Fetching Edge Script...",
          "Fetching Edge Script...",
        ]);
        expect(w.prompt.asked()).toEqual([]);
      }),
  );

  effectTest("an id given wins over the link", () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write("/work/project/.bunny/script.json", LINKED);
      const w = world({ files });
      const selected = yield* Effect.provide(
        selectScript({ id: SEEDED.alpha, output: "text" }),
        w.layer,
      );
      expect(selected.script.id).toBe(SEEDED.alpha);
    }),
  );

  effectTest("no id given: the linked script is read, not picked", () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write("/work/project/.bunny/script.json", LINKED);
      const w = world({ files });
      const selected = yield* Effect.provide(
        selectScript({ output: "json" }),
        w.layer,
      );
      expect(selected.script.id).toBe(SEEDED.beta);
      expect(selected.picked).toEqual(Option.none());
      expect(w.reads).toEqual([`get ${SEEDED.beta}`]);
    }),
  );

  // Zero and a non-number were once read as "no id", and the link was not consulted for them either: they are refused like any other.
  for (const id of [0, Number.NaN, -5, 1.5, Number.POSITIVE_INFINITY]) {
    for (const output of ["text", "json"] as const) {
      effectTest(
        `an id of ${id} is refused before anything is read, never replaced by the link (${output})`,
        () =>
          Effect.gen(function* () {
            const files = new MemoryFiles("/work/project");
            files.write("/work/project/.bunny/script.json", LINKED);
            const w = world({ files });
            const failure = yield* Effect.flip(
              Effect.provide(selectScript({ id, output }), w.layer),
            );
            expect(failure).toMatchObject({
              _tag: "InvalidScriptId",
              given: id,
            });
            expect(w.reads).toEqual([]);
            expect(w.prompt.asked()).toEqual([]);
          }),
      );
    }
  }

  effectTest(
    "without an id or a link, under JSON: NoLinkedScript, nothing read, no picker",
    () =>
      Effect.gen(function* () {
        const w = world();
        const failure = yield* Effect.flip(
          Effect.provide(selectScript({ output: "json" }), w.layer),
        );
        expect(failure._tag).toBe("NoLinkedScript");
        expect(w.reads).toEqual([]);
        expect(w.prompt.asked()).toEqual([]);
      }),
  );

  effectTest(
    "without an id or a link, in text: the picker offers the listed scripts by name, and the one chosen is read",
    () =>
      Effect.gen(function* () {
        const account = seededAccount();
        const beta = account.scripts.find(
          (script) => script.id === SEEDED.beta,
        );
        if (beta === undefined)
          throw new Error("the seeded account has no beta");
        const w = world({
          account,
          answers: (listed) =>
            listed.filter((script) => script.id === SEEDED.beta),
        });
        const selected = yield* Effect.provide(
          selectScript({ output: "text" }),
          w.layer,
        );
        expect(selected).toEqual({ script: beta, picked: Option.some("here") });
        expect(w.reads).toEqual(["list", `get ${SEEDED.beta}`]);
        expect(w.prompt.asked()).toEqual([
          {
            operation: "select",
            message: "Select a script:",
            choices: [
              "alpha-standalone (1001)",
              "beta-middleware (1002)",
              "gamma-bare (1003)",
            ],
          },
        ]);
        expect(w.prompt.unused()).toEqual([]);
      }),
  );

  effectTest(
    "a cancelled picker is PromptUnanswered, and no script is read",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: () => [CANCEL] });
        const failure = yield* Effect.flip(
          Effect.provide(selectScript({ output: "text" }), w.layer),
        );
        expect(failure._tag).toBe("PromptUnanswered");
        expect(w.reads).toEqual(["list"]);
      }),
  );

  effectTest(
    "an account with nothing to pick is NoScriptsToPick, and no picker opens",
    () =>
      Effect.gen(function* () {
        const w = world({
          account: {
            scripts: [],
            secrets: new Map(),
            releases: new Map(),
            statistics: new Map(),
          },
        });
        const failure = yield* Effect.flip(
          Effect.provide(selectScript({ output: "text" }), w.layer),
        );
        expect(failure._tag).toBe("NoScriptsToPick");
        expect(w.prompt.asked()).toEqual([]);
      }),
  );

  effectTest("a DNS script is never offered, and can still be named", () =>
    Effect.gen(function* () {
      const w = world();
      const selected = yield* Effect.provide(
        selectScript({ id: SEEDED.delta, output: "text" }),
        w.layer,
      );
      expect(selected.script.kind).toBe("dns");
    }),
  );

  for (const [name, args] of [
    ["with an id", { id: SEEDED.alpha, output: "text" }],
    ["at the picker", { output: "text" }],
    ["with no id under JSON", { output: "json" }],
    ["with an id that is not one", { id: -5, output: "json" }],
  ] as const) {
    effectTest(
      `not logged in, ${name}: NotLoggedIn first, and nothing is read`,
      () =>
        Effect.gen(function* () {
          const w = world({ loggedIn: false });
          const failure = yield* Effect.flip(
            Effect.provide(selectScript(args), w.layer),
          );
          expect(failure._tag).toBe("NotLoggedIn");
          expect(w.reads).toEqual([]);
          expect(w.prompt.asked()).toEqual([]);
        }),
    );
  }

  for (const output of ["table", "csv", "markdown"] as const) {
    effectTest(
      `the picker opens for --output ${output}: only JSON goes without it`,
      () =>
        Effect.gen(function* () {
          const w = world({
            answers: (listed) =>
              listed.filter((script) => script.id === SEEDED.alpha),
          });
          const selected = yield* Effect.provide(
            selectScript({ output }),
            w.layer,
          );
          expect(selected.picked).toEqual(Option.some("here"));
          expect(w.prompt.asked().length).toBe(1);
        }),
    );
  }

  effectTest("a script that does not exist is ScriptNotFound", () =>
    Effect.gen(function* () {
      const w = world();
      const failure = yield* Effect.flip(
        Effect.provide(
          selectScript({ id: SEEDED.missing, output: "text" }),
          w.layer,
        ),
      );
      expect(failure).toMatchObject({
        _tag: "ScriptNotFound",
        id: SEEDED.missing,
      });
    }),
  );
});

describe("offerLink", () => {
  const alpha = () => {
    const script = seededAccount().scripts[0];
    if (script === undefined) throw new Error("the seeded account is empty");
    return script;
  };

  effectTest("nothing is offered for a script that was not picked", () =>
    Effect.gen(function* () {
      const w = world();
      yield* Effect.provide(
        offerLink({ script: alpha(), picked: Option.none() }, undefined),
        w.layer,
      );
      expect(w.prompt.asked()).toEqual([]);
      expect(w.output.lines()).toEqual([]);
    }),
  );

  const FILE = "/work/project/bunny.jsonc";
  const LINK = "/work/project/.bunny/script.json";
  const VERSION = '"version": "2026-05-11"';
  const NO_SECTION = `{\n  ${VERSION}\n}\n`;
  const ADDED = `{\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n`;
  const MADE = `{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n`;
  const APPS_ONLY = `{\n  ${VERSION},\n  "app": {\n    "name": "shop"\n  }\n}\n`;
  const picked = (script = alpha()): SelectedScript => ({
    script,
    picked: Option.some("here"),
  });
  const offered = (
    w: ReturnType<typeof world>,
    link: boolean | undefined,
    selected = picked(),
  ) => Effect.exit(Effect.provide(offerLink(selected, link), w.layer));
  /** A file service and a state directory that die on any call, and note it: nothing of the project may be read. */
  const dying = () => {
    const calls: string[] = [];
    const dies =
      (name: string) =>
      (..._given: ReadonlyArray<unknown>): Effect.Effect<never> =>
        Effect.suspend(() => {
          calls.push(name);
          return Effect.dieMessage(`${name} was called`);
        });
    const config: ProjectConfigService = {
      directory: dies("directory"),
      // Which file the run has is no read of the project: answered, unbound, and not counted.
      runFile: () =>
        Effect.succeed({
          path: "/work/project/bunny.jsonc",
          directory: "/work/project",
          given: false,
        }),
      read: dies("read"),
      readHere: dies("readHere"),
      directoryOf: dies("directoryOf"),
      writable: dies("writable"),
      rewrite: dies("rewrite"),
      creatableHere: dies("creatableHere"),
      createHere: dies("createHere"),
      readPlainIn: dies("readPlainIn"),
      creatableIn: dies("creatableIn"),
      createIn: dies("createIn"),
      readAbove: dies("readAbove"),
    };
    const state: ProjectDirectoryService = {
      locate: dies("locate"),
      pathOf: (root, name) => {
        calls.push("pathOf");
        throw new Error(`pathOf ${root} ${name} was called`);
      },
      read: dies("state read"),
      write: dies("state write"),
      readPlain: dies("readPlain"),
      remove: dies("remove"),
    };
    return {
      calls,
      layer: Layer.mergeAll(
        Layer.succeed(ProjectConfig, config),
        Layer.succeed(ProjectDirectory, state),
      ),
    };
  };

  effectTest(
    "--link on a script that was not picked: nothing read, asked or printed; no bunny.jsonc",
    () =>
      Effect.gen(function* () {
        const w = world();
        const services = dying();
        yield* Effect.provide(
          offerLink({ script: alpha(), picked: Option.none() }, true),
          Layer.merge(w.layer, services.layer),
        );
        expect(services.calls).toEqual([]);
        expect(w.prompt.asked()).toEqual([]);
        expect(w.output.lines()).toEqual([]);
        expect(w.configs.size).toBe(0);
      }),
  );

  effectTest("--link: written with no question, and the Wrote line", () =>
    Effect.gen(function* () {
      const w = world();
      expect(Exit.isSuccess(yield* offered(w, true))).toBe(true);
      expect(w.prompt.asked()).toEqual([]);
      expect(w.configs.get(FILE)?.text).toBe(MADE);
      expect(w.output.lines()).toEqual([
        { channel: "log", text: "" },
        { channel: "success", text: "Linked to alpha-standalone (1001)." },
        {
          channel: "success",
          text: "Wrote bunny.jsonc (script 1001). Commit it.",
        },
      ]);
    }),
  );

  effectTest(
    "a DNS script picked, in the branch outside a configured project and in the configured branch, with and without --link: the DNS line whole, nothing read, asked or written, offerLink succeeds",
    () =>
      Effect.gen(function* () {
        const DNS_LINE =
          "This directory was not linked. Script 1004 is a DNS script, which bunny.jsonc does not record. Give its id to each `bunny scripts` command you run; `bunny dns scripts link 1004` links it for `bunny dns scripts` only.";
        // The listing never offers a DNS script: the read of the one picked answers that kind.
        const asDns = (script: Script): Script =>
          script.id === SEEDED.alpha
            ? { ...script, id: SEEDED.delta, kind: "dns" }
            : script;
        const pickAlpha = (listed: ReadonlyArray<ScriptSummary>) =>
          listed.filter((script) => script.id === SEEDED.alpha);
        const worlds = [
          // Outside a configured project, below a file with no section: the DNS line, not the not-offered line.
          world({
            files: new MemoryFiles("/work/project/app"),
            configs: new Map([[FILE, { text: APPS_ONLY }]]),
            answers: pickAlpha,
            answered: asDns,
          }),
          // The configured branch.
          world({
            configs: new Map([
              [FILE, { text: `{\n  ${VERSION},\n  "scripts": {}\n}\n` }],
            ]),
            answers: pickAlpha,
            answered: asDns,
          }),
        ];
        for (const w of worlds) {
          const selected = yield* Effect.provide(
            selectScript({ output: "text" }),
            w.layer,
          );
          expect(selected.script.kind).toBe("dns");
          for (const link of [undefined, true]) {
            const services = dying();
            const before = w.output.lines().length;
            const exit = yield* Effect.exit(
              Effect.provide(
                offerLink(selected, link),
                Layer.merge(w.layer, services.layer),
              ),
            );
            expect(Exit.isSuccess(exit)).toBe(true);
            expect(services.calls).toEqual([]);
            expect(w.output.lines().slice(before)).toEqual([
              { channel: "log", text: "" },
              { channel: "info", text: DNS_LINE },
            ]);
          }
          // The pick alone was asked.
          expect(w.prompt.asked()).toHaveLength(1);
        }
        expect(worlds[0]?.configs.get(FILE)?.text).toBe(APPS_ONLY);
        expect(worlds[0]?.configs.size).toBe(1);
      }),
  );

  effectTest("--no-link: only the blank line", () =>
    Effect.gen(function* () {
      const w = world();
      const services = dying();
      const exit = yield* Effect.exit(
        Effect.provide(
          offerLink(picked(), false),
          Layer.merge(w.layer, services.layer),
        ),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(services.calls).toEqual([]);
      expect(w.output.lines()).toEqual([{ channel: "log", text: "" }]);
      expect(w.prompt.asked()).toEqual([]);
      // The control: without --no-link the same services are called, and die.
      const control = dying();
      const asked = yield* Effect.exit(
        Effect.provide(
          offerLink(picked(), true),
          Layer.merge(world().layer, control.layer),
        ),
      );
      expect(Exit.isFailure(asked)).toBe(true);
      expect(control.calls.length).toBeGreaterThan(0);
    }),
  );

  effectTest(
    "a picked script, the offer accepted: the question names bunny.jsonc, the file is written, and the lines are Linked to then Wrote",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: () => [true] });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked().map((asked) => asked.message)).toEqual([
          'Create bunny.jsonc with scripts.id 1001 ("alpha-standalone")?',
        ]);
        expect(w.configs.get(FILE)?.text).toBe(MADE);
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          { channel: "success", text: "Linked to alpha-standalone (1001)." },
          {
            channel: "success",
            text: "Wrote bunny.jsonc (script 1001). Commit it.",
          },
        ]);
      }),
  );

  effectTest(
    "the offer declined: the question is asked once, and nothing is written",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: () => [false] });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked()).toHaveLength(1);
        expect(w.configs.size).toBe(0);
        expect(w.output.lines()).toEqual([{ channel: "log", text: "" }]);
      }),
  );

  effectTest("the question's two forms, with the name quoted and escaped", () =>
    Effect.gen(function* () {
      const named = { ...alpha(), name: 'my "site"\u200b' };
      const fresh = world({ answers: () => [false] });
      yield* offered(fresh, undefined, picked(named));
      const there = world({
        answers: () => [false],
        configs: new Map([[FILE, { text: NO_SECTION }]]),
      });
      yield* offered(there, undefined, picked(named));
      expect(
        [fresh, there].map((w) =>
          w.prompt.asked().map((asked) => asked.message),
        ),
      ).toEqual([
        ['Create bunny.jsonc with scripts.id 1001 ("my \\"site\\"\\u{200b}")?'],
        ['Write scripts.id 1001 ("my \\"site\\"\\u{200b}") to bunny.jsonc?'],
      ]);
    }),
  );

  effectTest(
    "the directory cannot take the write: no question, the warning, and offerLink succeeds",
    () =>
      Effect.gen(function* () {
        const w = world({ uncreatable: () => "EACCES" });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked()).toEqual([]);
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          {
            channel: "warn",
            text: "This directory was not linked. bunny.jsonc cannot be created in this directory (EACCES). Make the directory writable.",
          },
        ]);
      }),
  );

  effectTest(
    "the directory cannot take the write for a reason with no remedy: the line ends with the reason",
    () =>
      Effect.gen(function* () {
        const w = world({ uncreatable: () => "ENOTDIR" });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked()).toEqual([]);
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          {
            channel: "warn",
            text: "This directory was not linked. bunny.jsonc cannot be created in this directory (ENOTDIR).",
          },
        ]);
      }),
  );

  effectTest(
    "a section naming the picked script, written between the pick and the check: the question, and on a yes the already line, nothing written",
    () =>
      Effect.gen(function* () {
        const NAMED_HERE = `{\n  ${VERSION},\n  "scripts": { "id": 1001 }\n}\n`;
        const w = world({
          answers: () => [true],
          configs: new Map([[FILE, { text: NAMED_HERE }]]),
        });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked().map((asked) => asked.message)).toEqual([
          'Write scripts.id 1001 ("alpha-standalone") to bunny.jsonc?',
        ]);
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          { channel: "success", text: "Linked to alpha-standalone (1001)." },
          {
            channel: "success",
            text: "bunny.jsonc already names script 1001; nothing was written.",
          },
        ]);
        expect(w.configs.get(FILE)?.text).toBe(NAMED_HERE);
      }),
  );

  effectTest(
    "a blank bunny.jsonc here: no question, This directory was not linked. bunny.jsonc holds no configuration. Remove it.",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: new Map([[FILE, { text: "// nothing\n" }]]),
        });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked()).toEqual([]);
        expect(w.output.lines().at(-1)).toEqual({
          channel: "warn",
          text: "This directory was not linked. bunny.jsonc holds no configuration. Remove it.",
        });
        expect(w.configs.get(FILE)?.text).toBe("// nothing\n");
      }),
  );

  effectTest("--link where it is refused: the same warning, no failure", () =>
    Effect.gen(function* () {
      const w = world({ configs: new Map([[FILE, { text: "// nothing\n" }]]) });
      expect(Exit.isSuccess(yield* offered(w, true))).toBe(true);
      expect(w.output.lines().at(-1)).toEqual({
        channel: "warn",
        text: "This directory was not linked. bunny.jsonc holds no configuration. Remove it.",
      });
    }),
  );

  effectTest(
    "a write that did not happen, by reason: the offer's line, and offerLink succeeds",
    () =>
      Effect.gen(function* () {
        const toLink = "Run `bunny scripts link --id 1001` to link it.";
        const ID_1003 = `{\n  ${VERSION},\n  "scripts": { "id": 1003 }\n}\n`;
        const gone = { directory: false };
        const full = { disk: false };
        const rows: ReadonlyArray<readonly [World, string]> = [
          [
            {
              configs: new Map([[FILE, { text: NO_SECTION }]]),
              whenAsked: (configs) => configs.set(FILE, { text: ID_1003 }),
            },
            "This directory was not linked. bunny.jsonc names script 1003 now (scripts.id), and was left as it is. To link script 1001 instead, change scripts.id in bunny.jsonc by hand.",
          ],
          [
            {
              configs: new Map([[FILE, { text: NO_SECTION }]]),
              whenAsked: (configs) =>
                configs.set(FILE, { text: `{\n  ${VERSION} // pinned\n}\n` }),
            },
            `This directory was not linked. bunny.jsonc changed during the link, and was left as it is. ${toLink}`,
          ],
          [
            { whenAsked: (configs) => configs.set(FILE, { text: "{}\n" }) },
            `This directory was not linked. A bunny.jsonc appeared in this directory during the link, and was left as it is. ${toLink}`,
          ],
          [
            {
              configs: new Map([[FILE, { text: NO_SECTION }]]),
              whenAsked: (configs) => configs.delete(FILE),
            },
            `This directory was not linked. bunny.jsonc is no longer there; nothing was written. ${toLink}`,
          ],
          [
            {
              uncreatable: () => (gone.directory ? "ENOENT" : undefined),
              whenAsked: () => {
                gone.directory = true;
              },
            },
            "This directory was not linked. This directory is no longer there; nothing was written.",
          ],
          [
            {
              uncreatable: () => (full.disk ? "ENOSPC" : undefined),
              whenAsked: () => {
                full.disk = true;
              },
            },
            "This directory was not linked. bunny.jsonc may be there, incomplete (ENOSPC). Remove it, then run `bunny scripts link --id 1001` to link it.",
          ],
          [
            {
              configs: new Map([[FILE, { text: NO_SECTION }]]),
              whenAsked: (configs) =>
                configs.set(FILE, { text: NO_SECTION, unwritable: "ENOSPC" }),
            },
            "This directory was not linked. Could not write bunny.jsonc (ENOSPC). Check the file, then run `bunny scripts link --id 1001` to link it.",
          ],
        ];
        for (const [options, line] of rows) {
          const w = world({ answers: () => [true], ...options });
          expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
          expect(w.output.lines().at(-1)).toEqual({
            channel: "warn",
            text: line,
          });
          expect(
            w.output.lines().filter((printed) => printed.channel === "success"),
          ).toEqual([]);
        }
        // A section naming a script, written between the pick and the check: refused before the question.
        const named = world({ configs: new Map([[FILE, { text: ID_1003 }]]) });
        expect(Exit.isSuccess(yield* offered(named, undefined))).toBe(true);
        expect(named.prompt.asked()).toEqual([]);
        expect(named.output.lines().at(-1)).toEqual({
          channel: "warn",
          text: "This directory was not linked. bunny.jsonc names script 1003 already (scripts.id). To link script 1001 instead, change scripts.id in bunny.jsonc by hand.",
        });
      }),
  );

  const BELOW = "/work/project/app";
  const below = (options: World = {}) =>
    world({
      files: new MemoryFiles(BELOW),
      configs: new Map([[FILE, { text: APPS_ONLY }]]),
      ...options,
    });
  const NOT_OFFERED =
    "This directory was not linked. A bunny.jsonc made here would hide ../bunny.jsonc. Run `bunny scripts link --id 1001` to link it anyway.";

  effectTest(
    "below a bunny.jsonc with no section and none here: nothing asked, nothing written, the not-offered line whole, offerLink succeeds",
    () =>
      Effect.gen(function* () {
        const w = below();
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.prompt.asked()).toEqual([]);
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          { channel: "info", text: NOT_OFFERED },
        ]);
        expect([...w.configs.keys()]).toEqual([FILE]);
        expect(w.configs.get(FILE)?.text).toBe(APPS_ONLY);
      }),
  );

  effectTest(
    "the same where no file can be made here: the not-offered line, not the warning",
    () =>
      Effect.gen(function* () {
        const w = below({ uncreatable: () => "EACCES" });
        expect(Exit.isSuccess(yield* offered(w, undefined))).toBe(true);
        expect(w.output.lines().at(-1)).toEqual({
          channel: "info",
          text: NOT_OFFERED,
        });
      }),
  );

  effectTest(
    "the same with --link: bunny.jsonc made here, the warning naming the file above, which is unchanged",
    () =>
      Effect.gen(function* () {
        const w = below();
        expect(Exit.isSuccess(yield* offered(w, true))).toBe(true);
        expect(w.configs.get(`${BELOW}/bunny.jsonc`)?.text).toBe(MADE);
        expect(w.configs.get(FILE)?.text).toBe(APPS_ONLY);
        expect(w.output.lines().slice(-2)).toEqual([
          {
            channel: "success",
            text: "Wrote bunny.jsonc (script 1001). Commit it.",
          },
          {
            channel: "warn",
            text: "../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
          },
        ]);
      }),
  );

  effectTest(
    "a .bunny that leaves the project, a script.json behind it: bunny.jsonc written, nothing under .bunny touched",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.write("/elsewhere/script.json", '{"scriptType":1}');
        files.link("/work/project/.bunny", "/elsewhere");
        const w = world({ files });
        expect(Exit.isSuccess(yield* offered(w, true))).toBe(true);
        expect(w.configs.get(FILE)?.text).toBe(MADE);
        expect(files.read("/elsewhere/script.json")?.content).toBe(
          '{"scriptType":1}',
        );
        expect(files.isLink("/work/project/.bunny")).toBe(true);
      }),
  );

  effectTest(
    "a section added to a file with no section, with a link here that is removed",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.write(LINK, '{"scriptType":1}');
        const w = world({
          files,
          configs: new Map([[FILE, { text: NO_SECTION }]]),
        });
        expect(Exit.isSuccess(yield* offered(w, true))).toBe(true);
        expect(w.configs.get(FILE)?.text).toBe(ADDED);
        expect(files.read(LINK)).toBeUndefined();
        expect(w.output.lines().at(-1)).toEqual({
          channel: "success",
          text: "Wrote the scripts section of bunny.jsonc (script 1001) and removed .bunny/script.json. Commit bunny.jsonc.",
        });
      }),
  );
});

describe("offerLink, for a run given its file", () => {
  const SHOWN = "apps/my api/x.jsonc";
  const NAMED = `/work/project/${SHOWN}`;
  const APPS =
    '{\n  "version": "2026-05-11",\n  "app": { "name": "shop" }\n}\n';
  const pickAlpha = (listed: ReadonlyArray<ScriptSummary>) =>
    listed.filter((script) => script.id === SEEDED.alpha);
  /** The picker, then the offer, in a bound world. */
  const offered = (options: World) =>
    Effect.gen(function* () {
      const w = world(options);
      const selected = yield* Effect.provide(
        selectScript({ output: "text" }),
        w.layer,
      );
      const before = w.output.lines().length;
      yield* Effect.provide(offerLink(selected, undefined), w.layer);
      return { w, said: w.output.lines().slice(before) };
    });

  effectTest(
    "bound: a DNS script picked: the line names the file given and opens with The script was not linked",
    () =>
      Effect.gen(function* () {
        const { said } = yield* offered({
          config: NAMED,
          configs: new Map([[NAMED, { text: APPS }]]),
          answers: pickAlpha,
          answered: (script) =>
            script.id === SEEDED.alpha
              ? { ...script, id: SEEDED.delta, kind: "dns" }
              : script,
        });
        expect(said).toEqual([
          { channel: "log", text: "" },
          {
            channel: "info",
            text: `The script was not linked. Script 1004 is a DNS script, which ${SHOWN} does not record. Give its id to each \`bunny scripts\` command you run; \`bunny dns scripts link 1004\` links it for \`bunny dns scripts\` only.`,
          },
        ]);
      }),
  );

  effectTest(
    "bound: a named file the offer cannot write: the refusal names it, and nothing is asked",
    () =>
      Effect.gen(function* () {
        const { w, said } = yield* offered({
          config: NAMED,
          configs: new Map([[NAMED, { text: APPS, unwritable: "EROFS" }]]),
          answers: pickAlpha,
        });
        expect(said).toEqual([
          { channel: "log", text: "" },
          {
            channel: "warn",
            text: `The script was not linked. ${SHOWN} cannot take scripts.id (the file is read-only). Make the file writable.`,
          },
        ]);
        expect(w.prompt.asked()).toHaveLength(1);
      }),
  );

  effectTest(
    "bound: a write that loses its race: the remedy links with --config",
    () =>
      Effect.gen(function* () {
        const { said } = yield* offered({
          config: NAMED,
          configs: new Map([[NAMED, { text: APPS }]]),
          answers: (listed) => [...pickAlpha(listed), true],
          whenAsked: (configs) => configs.set(NAMED, { text: "{ not json" }),
        });
        expect(said).toContainEqual({
          channel: "warn",
          text: `The script was not linked. ${SHOWN} changed during the link, and was left as it is. Run \`bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'\` to link it.`,
        });
      }),
  );

  effectTest(
    "bound: the configured branch's question escapes a path given with a character that is not seen",
    () =>
      Effect.gen(function* () {
        const hidden = "/work/project/apps/a\u200bb/x.jsonc";
        const { w } = yield* offered({
          config: hidden,
          configs: new Map([
            [
              hidden,
              {
                text: '{\n  "version": "2026-05-11",\n  "scripts": {}\n}\n',
              },
            ],
          ]),
          answers: (listed) => [...pickAlpha(listed), false],
        });
        expect(w.prompt.asked().at(-1)?.message).toBe(
          'Write scripts.id 1001 to "apps/a\\u{200b}b/x.jsonc"?',
        );
      }),
  );

  effectTest(
    "bound: the configured branch, answered yes: the line that says the id was written escapes a path given with a character that is not seen",
    () =>
      Effect.gen(function* () {
        const hidden = "/work/project/apps/a\u200bb/x.jsonc";
        const { said } = yield* offered({
          config: hidden,
          configs: new Map([
            [
              hidden,
              {
                text: '{\n  "version": "2026-05-11",\n  "scripts": {}\n}\n',
              },
            ],
          ]),
          answers: (listed) => [...pickAlpha(listed), true],
        });
        expect(said.map((line) => line.text).join("\n")).toContain(
          'Wrote scripts.id 1001 to "apps/a\\u{200b}b/x.jsonc".',
        );
      }),
  );
});

describe("offerLink on disk, through a bunny.jsonc that is a symbolic link", () => {
  /** A project whose `bunny.jsonc` is a link to `../outside/bunny.jsonc`, which holds `text` when one is given. */
  const linked = (text?: string) =>
    Effect.map(temporaryDirectory("offer-config-link"), (root) => {
      const project = join(root, "project");
      const outside = join(root, "outside");
      mkdirSync(project);
      mkdirSync(outside);
      const target = join(outside, "bunny.jsonc");
      if (text !== undefined) writeFileSync(target, text);
      symlinkSync(target, join(project, "bunny.jsonc"));
      return { project, outside, target };
    });
  const onDisk = (project: string) => {
    const w = world({
      answers: (listed) => [
        ...listed.filter((script) => script.id === SEEDED.alpha),
      ],
    });
    return {
      w,
      layer: Layer.mergeAll(
        w.layer,
        Layer.succeed(ProjectConfig, liveProjectConfig({ cwd: () => project })),
        Layer.succeed(
          ProjectDirectory,
          liveProjectDirectory(() => project),
        ),
      ),
    };
  };
  const APPS = '{\n  "version": "2026-05-11",\n  "app": {}\n}\n';

  effectTest(
    "the target gains the section, and the name stays a link; the project's link file is removed, and the one beside the target is untouched",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { project, outside, target } = yield* linked(APPS);
          mkdirSync(join(project, ".bunny"));
          writeFileSync(
            join(project, ".bunny", "script.json"),
            '{"scriptType":1}',
          );
          mkdirSync(join(outside, ".bunny"));
          writeFileSync(join(outside, ".bunny", "script.json"), '{"id":1003}');
          const { layer } = onDisk(project);
          yield* Effect.provide(
            Effect.flatMap(selectScript({ output: "text" }), (selected) =>
              offerLink(selected, true),
            ),
            layer,
          );
          expect(readFileSync(target, "utf8")).toBe(
            '{\n  "version": "2026-05-11",\n  "app": {},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n',
          );
          expect(lstatSync(join(project, "bunny.jsonc")).isSymbolicLink()).toBe(
            true,
          );
          expect(
            lstatSync(join(project, ".bunny", "script.json"), {
              throwIfNoEntry: false,
            }),
          ).toBeUndefined();
          expect(
            readFileSync(join(outside, ".bunny", "script.json"), "utf8"),
          ).toBe('{"id":1003}');
        }),
      ),
  );

  effectTest(
    "a dangling link fails the command before the picker, and nothing is made at its target",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { project, target } = yield* linked();
          const { w, layer } = onDisk(project);
          const exit = yield* Effect.exit(
            Effect.provide(selectScript({ output: "text" }), layer),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          expect(w.prompt.asked()).toEqual([]);
          expect(lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
        }),
      ),
  );
});

describe("selectScript and offerLink, in a project whose bunny.jsonc has a scripts section", () => {
  const FILE = "/work/project/bunny.jsonc";
  const LINK = "/work/project/.bunny/script.json";
  const section = (body: string) =>
    `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;
  const NO_ID = section('{\n    "main": "dist/index.js"\n  }');
  const withId = (id: number) =>
    section(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);
  const configured = (text: string, options: World = {}) =>
    world({ ...options, configs: new Map([[FILE, { text }]]) });

  effectTest(
    "no id given: the section's script is read, not picked, and the link beside it is not the one read",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.write(LINK, LINKED);
        const w = configured(withId(SEEDED.alpha), { files });
        const selected = yield* Effect.provide(
          selectScript({ output: "text" }),
          w.layer,
        );
        expect(selected.script.id).toBe(SEEDED.alpha);
        expect(selected.picked).toEqual(Option.none());
        expect(w.reads).toEqual([`get ${SEEDED.alpha}`]);
        expect(files.read(LINK)?.content).toBe(LINKED);
      }),
  );

  effectTest(
    "an id given wins over the section, and nothing of the project is written",
    () =>
      Effect.gen(function* () {
        const w = configured(withId(SEEDED.alpha));
        const selected = yield* Effect.provide(
          selectScript({ id: SEEDED.gamma, output: "text" }),
          w.layer,
        );
        expect(selected.script.id).toBe(SEEDED.gamma);
        expect(w.configs.get(FILE)?.text).toBe(withId(SEEDED.alpha));
      }),
  );

  effectTest(
    "no id in the section and a link beside it: the link's script is read, its id written, the link removed",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.write(LINK, LINKED);
        const w = configured(NO_ID, { files });
        const selected = yield* Effect.provide(
          selectScript({ output: "text" }),
          w.layer,
        );
        expect(selected.script.id).toBe(SEEDED.beta);
        expect(selected.picked).toEqual(Option.none());
        expect(w.configs.get(FILE)?.text).toBe(withId(SEEDED.beta));
        expect(files.read(LINK)).toBeUndefined();
        expect(w.prompt.asked()).toEqual([]);
      }),
  );

  effectTest(
    "logged out: the login is what fails, and nothing of the project is read or written, a link to merge included",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.write(LINK, LINKED);
        const w = configured(NO_ID, { files, loggedIn: false });
        const failure = yield* Effect.flip(
          Effect.provide(selectScript({ output: "text" }), w.layer),
        );
        expect(failure._tag).toBe("NotLoggedIn");
        expect(w.configs.get(FILE)?.text).toBe(NO_ID);
        expect(files.read(LINK)?.content).toBe(LINKED);
        // A file that cannot be read as one is not what is reported either.
        const broken = configured('{\n  "scripts": \n', { loggedIn: false });
        expect(
          (yield* Effect.flip(
            Effect.provide(
              selectScript({ id: SEEDED.alpha, output: "text" }),
              broken.layer,
            ),
          ))._tag,
        ).toBe("NotLoggedIn");
      }),
  );

  effectTest(
    "a broken file: with no id given the command fails and no script is read; with an id given the file is passed over and that script is read",
    () =>
      Effect.gen(function* () {
        const broken = configured('{\n  "scripts": \n');
        const failure = yield* Effect.flip(
          Effect.provide(selectScript({ output: "text" }), broken.layer),
        );
        expect(failure._tag).toBe("ScriptsConfigInvalid");
        expect(broken.reads).toEqual([]);
        const selected = yield* Effect.provide(
          selectScript({ id: SEEDED.alpha, output: "text" }),
          broken.layer,
        );
        expect(selected.script.id).toBe(SEEDED.alpha);
        expect(broken.reads).toEqual([`get ${SEEDED.alpha}`]);
        expect(broken.configs.get(FILE)?.text).toBe('{\n  "scripts": \n');
      }),
  );

  effectTest(
    "no id anywhere, under JSON: ScriptsIdMissing with how the command takes an id, nothing read, no picker",
    () =>
      Effect.gen(function* () {
        for (const argument of ["positional", "flag"] as const) {
          const w = configured(NO_ID);
          const failure = yield* Effect.flip(
            Effect.provide(selectScript({ output: "json" }, argument), w.layer),
          );
          expect(failure).toMatchObject({
            _tag: "ScriptsIdMissing",
            path: "bunny.jsonc",
            argument,
          });
          expect(w.reads).toEqual([]);
          expect(w.prompt.asked()).toEqual([]);
        }
      }),
  );

  effectTest(
    "the section's script does not exist: the failure says which file names it; typed, it fails as ever",
    () =>
      Effect.gen(function* () {
        const w = configured(withId(SEEDED.missing));
        expect(
          yield* Effect.flip(
            Effect.provide(selectScript({ output: "text" }), w.layer),
          ),
        ).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: "bunny.jsonc",
          cause: { _tag: "ScriptNotFound", id: SEEDED.missing },
        });
        expect(
          (yield* Effect.flip(
            Effect.provide(
              selectScript({ id: SEEDED.missing, output: "text" }),
              w.layer,
            ),
          ))._tag,
        ).toBe("ScriptNotFound");
      }),
  );

  effectTest(
    "no id anywhere, in text: the picker, and what was picked is to be remembered in the file; accepted, its id is written and no link is",
    () =>
      Effect.gen(function* () {
        const w = configured(NO_ID, {
          answers: (listed) => [
            ...listed.filter((script) => script.id === SEEDED.gamma),
            true,
          ],
        });
        const selected = yield* Effect.provide(
          selectScript({ output: "text" }),
          w.layer,
        );
        expect(
          Option.isSome(selected.picked) &&
            selected.picked.value !== "here" &&
            selected.picked.value.configuration.path,
        ).toBe("bunny.jsonc");
        yield* Effect.provide(offerLink(selected, undefined), w.layer);
        expect(w.prompt.asked().at(-1)).toMatchObject({
          message: `Write scripts.id ${SEEDED.gamma} to bunny.jsonc?`,
        });
        expect(w.configs.get(FILE)?.text).toBe(withId(SEEDED.gamma));
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          {
            channel: "success",
            text: `Wrote scripts.id ${SEEDED.gamma} to bunny.jsonc. Commit it.`,
          },
        ]);
      }),
  );

  effectTest(
    "below a section with no id in a file above: the offer writes scripts.id into that file, and makes none here",
    () =>
      Effect.gen(function* () {
        const w = world({
          files: new MemoryFiles("/work/project/app"),
          configs: new Map([[FILE, { text: NO_ID }]]),
          answers: (listed) => [
            ...listed.filter((script) => script.id === SEEDED.gamma),
            true,
          ],
        });
        const selected = yield* Effect.provide(
          selectScript({ output: "text" }),
          w.layer,
        );
        yield* Effect.provide(offerLink(selected, undefined), w.layer);
        expect(w.prompt.asked().at(-1)).toMatchObject({
          message: `Write scripts.id ${SEEDED.gamma} to ../bunny.jsonc?`,
        });
        expect(w.configs.get(FILE)?.text).toBe(withId(SEEDED.gamma));
        expect(w.configs.has("/work/project/app/bunny.jsonc")).toBe(false);
      }),
  );

  effectTest(
    "the offer declined, and --no-link: nothing is written; --link: written with no question",
    () =>
      Effect.gen(function* () {
        const pick = (listed: ReadonlyArray<ScriptSummary>) =>
          listed.filter((script) => script.id === SEEDED.gamma);
        const declined = configured(NO_ID, {
          answers: (listed) => [...pick(listed), false],
        });
        yield* Effect.provide(
          Effect.flatMap(selectScript({ output: "text" }), (selected) =>
            offerLink(selected, undefined),
          ),
          declined.layer,
        );
        expect(declined.configs.get(FILE)?.text).toBe(NO_ID);

        const skipped = configured(NO_ID, { answers: pick });
        yield* Effect.provide(
          Effect.flatMap(selectScript({ output: "text" }), (selected) =>
            offerLink(selected, false),
          ),
          skipped.layer,
        );
        expect(skipped.configs.get(FILE)?.text).toBe(NO_ID);
        expect(skipped.prompt.asked()).toHaveLength(1);

        const flagged = configured(NO_ID, { answers: pick });
        yield* Effect.provide(
          Effect.flatMap(selectScript({ output: "text" }), (selected) =>
            offerLink(selected, true),
          ),
          flagged.layer,
        );
        expect(flagged.configs.get(FILE)?.text).toBe(withId(SEEDED.gamma));
        expect(flagged.prompt.asked()).toHaveLength(1);
      }),
  );
});

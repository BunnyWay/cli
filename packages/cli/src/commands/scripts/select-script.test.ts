import { describe, expect } from "bun:test";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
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
import { Effect, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { offerLink, selectScript } from "./select-script.ts";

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
        held.get(id),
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
    Layer.succeed(ProjectConfig, memoryProjectConfig(configs, files.cwd)),
    Layer.succeed(Prompt, prompt.prompt),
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
        expect(selected).toEqual({ script: beta, picked: Option.some("link") });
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
          expect(selected.picked).toEqual(Option.some("link"));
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

  effectTest("--link on a script that was not picked links nothing", () =>
    Effect.gen(function* () {
      const w = world();
      yield* Effect.provide(
        offerLink({ script: alpha(), picked: Option.none() }, true),
        w.layer,
      );
      expect(w.files.read("/work/project/.bunny/script.json")).toBeUndefined();
    }),
  );

  effectTest(
    "a picked script, the offer accepted: the link is written and reported",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: () => [true] });
        yield* Effect.provide(
          offerLink(
            { script: alpha(), picked: Option.some("link") },
            undefined,
          ),
          w.layer,
        );
        expect(w.files.read("/work/project/.bunny/script.json")).toEqual({
          content:
            '{\n  "id": 1001,\n  "name": "alpha-standalone",\n  "scriptType": 1\n}\n',
          mode: 0o600,
        });
        expect(w.output.lines()).toEqual([
          { channel: "log", text: "" },
          { channel: "success", text: "Linked to alpha-standalone (1001)." },
        ]);
      }),
  );

  effectTest("a picked script, the offer declined: nothing is written", () =>
    Effect.gen(function* () {
      const w = world({ answers: () => [false] });
      yield* Effect.provide(
        offerLink({ script: alpha(), picked: Option.some("link") }, undefined),
        w.layer,
      );
      expect(w.files.read("/work/project/.bunny/script.json")).toBeUndefined();
      expect(w.prompt.asked().map((asked) => asked.message)).toEqual([
        "Link this directory to alpha-standalone?",
      ]);
    }),
  );

  for (const [flag, written] of [
    [true, true],
    [false, false],
  ] as const) {
    effectTest(
      `--${flag ? "" : "no-"}link answers in advance: no question`,
      () =>
        Effect.gen(function* () {
          const w = world();
          yield* Effect.provide(
            offerLink({ script: alpha(), picked: Option.some("link") }, flag),
            w.layer,
          );
          expect(w.prompt.asked()).toEqual([]);
          expect(
            w.files.read("/work/project/.bunny/script.json") !== undefined,
          ).toBe(written);
        }),
    );
  }

  effectTest(
    "a state directory that leaves the project is refused: UnsafeProjectPath, nothing written, no success line",
    () =>
      Effect.gen(function* () {
        const files = new MemoryFiles("/work/project");
        files.link("/work/project/.bunny", "/elsewhere");
        const w = world({ files });
        const failure = yield* Effect.flip(
          Effect.provide(
            offerLink({ script: alpha(), picked: Option.some("link") }, true),
            w.layer,
          ),
        );
        expect(failure._tag).toBe("UnsafeProjectPath");
        expect(files.read("/elsewhere/script.json")).toBeUndefined();
        expect(
          w.output.lines().filter((line) => line.channel === "success"),
        ).toEqual([]);
      }),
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
            selected.picked.value !== "link" &&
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

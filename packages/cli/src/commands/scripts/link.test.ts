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
import { ScriptRepository } from "@bunny.net/scripting";
import {
  memoryScriptRepository,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { scriptedPrompt } from "@/core/effect/testing/scripted-prompt.ts";
import { runLink } from "./link.ts";
import { ScriptsProjectConfigured } from "./project-script.ts";

/** `link` refuses in a project whose `bunny.jsonc` has a `scripts` section, before anything else; elsewhere it links as ever. */

const ROOT = "/work/project";
const FILE = `${ROOT}/bunny.jsonc`;
const LINK = `${ROOT}/.bunny/script.json`;
const section = (body: string) =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;

const world = (config: string | undefined, loggedIn = true) => {
  const configs = new Map<string, MemoryConfigFile>();
  if (config !== undefined) configs.set(FILE, { text: config });
  const files = new MemoryFiles(ROOT);
  const held = memoryScriptRepository(seededAccount());
  let requests = 0;
  const counted = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.zipRight(
      Effect.sync(() => {
        requests += 1;
      }),
      effect,
    );
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, {
      ...held,
      list: counted(held.list),
      get: (id) => counted(held.get(id)),
    }),
    Layer.succeed(ProjectConfig, memoryProjectConfig(configs, ROOT)),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files)),
    Layer.succeed(Output, capturedOutput().output),
    Layer.succeed(Prompt, scriptedPrompt([]).prompt),
    Layer.succeed(Progress, recordingProgress().progress),
    Layer.succeed(ApiCredential, {
      account: Effect.succeed({
        credential: loggedIn
          ? Option.some(Redacted.make("a-test-key"))
          : Option.none(),
        apiUrl: Option.none(),
        profile: "default",
      }),
    }),
  );
  return { files, configs, layer, requests: () => requests };
};

describe("link, in a project whose bunny.jsonc has a scripts section", () => {
  const sections = [
    ["with an id", section(`{ "id": ${SEEDED.gamma} }`), true],
    ["with none", section("{}"), false],
  ] as const;
  for (const [name, text, named] of sections) {
    for (const loggedIn of [true, false]) {
      for (const id of [SEEDED.alpha, undefined]) {
        effectTest(
          `a section ${name}, ${loggedIn ? "logged in" : "logged out"}, ${id === undefined ? "no id typed" : "an id typed"}: refused, nothing fetched, nothing written`,
          () =>
            Effect.gen(function* () {
              const w = world(text, loggedIn);
              const failure = yield* Effect.flip(
                Effect.provide(
                  runLink({
                    output: "json",
                    ...(id === undefined ? {} : { id }),
                  }),
                  w.layer,
                ),
              );
              expect(failure).toEqual(
                new ScriptsProjectConfigured({
                  path: "bunny.jsonc",
                  id: named ? Option.some(SEEDED.gamma) : Option.none(),
                }),
              );
              expect(w.requests()).toBe(0);
              expect(w.files.read(LINK)).toBeUndefined();
              expect(w.configs.get(FILE)?.text).toBe(text);
            }),
        );
      }
    }
  }

  effectTest(
    "a file that cannot be read as one: with no id typed it fails the command, logged out too; with --id it is passed over and the directory is linked, as before",
    () =>
      Effect.gen(function* () {
        const BROKEN = '{\n  "scripts": \n';
        const loggedOut = world(BROKEN, false);
        expect(
          (yield* Effect.flip(
            Effect.provide(runLink({ output: "json" }), loggedOut.layer),
          ))._tag,
        ).toBe("ScriptsConfigInvalid");
        expect(loggedOut.requests()).toBe(0);
        const w = world(BROKEN);
        expect(
          yield* Effect.provide(
            runLink({ output: "json", id: SEEDED.alpha }),
            w.layer,
          ),
        ).toEqual({ id: SEEDED.alpha, name: "alpha-standalone" });
        expect(w.files.read(LINK)?.content).toContain(`"id": ${SEEDED.alpha}`);
        expect(w.configs.get(FILE)?.text).toBe(BROKEN);
        // A file the system will not read is passed over the same way.
        const unreadable = world(undefined);
        unreadable.configs.set(FILE, { unreadable: "EACCES" });
        expect(
          yield* Effect.provide(
            runLink({ output: "json", id: SEEDED.alpha }),
            unreadable.layer,
          ),
        ).toEqual({ id: SEEDED.alpha, name: "alpha-standalone" });
      }),
  );
});

describe("link, in a project with no scripts section", () => {
  for (const [name, text] of [
    ["no bunny.jsonc", undefined],
    [
      "a bunny.jsonc with no scripts section",
      '{\n  "version": "2026-05-11"\n}\n',
    ],
  ] as const) {
    effectTest(`${name}: the directory is linked as ever`, () =>
      Effect.gen(function* () {
        const w = world(text);
        expect(
          yield* Effect.provide(
            runLink({ output: "json", id: SEEDED.alpha }),
            w.layer,
          ),
        ).toEqual({ id: SEEDED.alpha, name: "alpha-standalone" });
        expect(w.files.read(LINK)?.content).toContain(`"id": ${SEEDED.alpha}`);
        expect(w.configs.get(FILE)?.text).toBe(text);
      }),
    );
  }
});

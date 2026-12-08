import { describe, expect, test } from "bun:test";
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
  IDS,
  memoryScriptRepository,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { configFlagErrors } from "../config-flag.ts";
import { type DomainTargetArgs, targetSuffix, targetZone } from "./target.ts";

/** The script a `domains` command means, in a project with a `scripts` section and in one without. Nobody is asked to pick here. */

const ROOT = "/work/project";
const FILE = `${ROOT}/bunny.jsonc`;
const LINK = `${ROOT}/.bunny/script.json`;
const section = (body: string) =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;
const NO_ID = section('{\n    "main": "dist/index.js"\n  }');
const withId = (id: number) =>
  section(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);

const world = (
  given: {
    config?: string;
    link?: string;
    loggedIn?: boolean;
    /** The file the run was given (`--config`), absolute, and its text. */
    bound?: { path: string; text: string };
  } = {},
) => {
  const configs = new Map<string, MemoryConfigFile>();
  if (given.config !== undefined) configs.set(FILE, { text: given.config });
  if (given.bound !== undefined) {
    configs.set(given.bound.path, { text: given.bound.text });
  }
  const files = new MemoryFiles(ROOT);
  if (given.link !== undefined) files.write(LINK, given.link, 0o600);
  const output = capturedOutput();
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, memoryScriptRepository(seededAccount())),
    Layer.succeed(
      ProjectConfig,
      memoryProjectConfig(configs, {
        cwd: ROOT,
        ...(given.bound === undefined ? {} : { config: given.bound.path }),
      }),
    ),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files)),
    Layer.succeed(Output, output.output),
    Layer.succeed(Progress, recordingProgress().progress),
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
  return { configs, files, output, layer };
};

const target = (w: ReturnType<typeof world>, args: DomainTargetArgs = {}) =>
  Effect.provide(targetZone(args), w.layer);

describe("targetZone", () => {
  effectTest(
    "a section with an id: its script and that script's zone, with no id typed; typed, the id wins",
    () =>
      Effect.gen(function* () {
        const w = world({ config: withId(SEEDED.alpha) });
        const found = yield* target(w);
        expect(found.script.id).toBe(SEEDED.alpha);
        expect(Number(found.zone)).toBe(IDS.alphaZone);
        const typed = yield* Effect.flip(target(w, { id: SEEDED.gamma }));
        // Gamma has no pull zone: the failure names the script that was typed.
        expect(typed).toMatchObject({
          _tag: "NoLinkedPullZone",
          script: SEEDED.gamma,
        });
      }),
  );

  effectTest(
    "a section with no id and a link beside it: the link's script, its id written and the link removed",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          link: `{"id":${SEEDED.alpha}}`,
        });
        expect((yield* target(w)).script.id).toBe(SEEDED.alpha);
        expect(w.configs.get(FILE)?.text).toBe(withId(SEEDED.alpha));
        expect(w.files.read(LINK)).toBeUndefined();
      }),
  );

  effectTest(
    "nothing names a script: ScriptsIdMissing beside a section, NoLinkedScript without one",
    () =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(target(world({ config: NO_ID }))),
        ).toMatchObject({
          _tag: "ScriptsIdMissing",
          path: "bunny.jsonc",
          argument: "positional",
        });
        expect((yield* Effect.flip(target(world())))._tag).toBe(
          "NoLinkedScript",
        );
      }),
  );

  effectTest(
    "logged out: the login is what fails, and a link to merge is left where it is",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          link: `{"id":${SEEDED.alpha}}`,
          loggedIn: false,
        });
        expect((yield* Effect.flip(target(w)))._tag).toBe("NotLoggedIn");
        expect(w.configs.get(FILE)?.text).toBe(NO_ID);
        expect(w.files.read(LINK)?.content).toBe(`{"id":${SEEDED.alpha}}`);
      }),
  );

  effectTest(
    "a broken file fails the command with no id typed, and is passed over with one; the section's script that does not exist says which file names it",
    () =>
      Effect.gen(function* () {
        const BROKEN = '{\n  "scripts": \n';
        expect(
          (yield* Effect.flip(target(world({ config: BROKEN }))))._tag,
        ).toBe("ScriptsConfigInvalid");
        expect(
          (yield* target(world({ config: BROKEN }), { id: SEEDED.alpha }))
            .script.id,
        ).toBe(SEEDED.alpha);
        expect(
          yield* Effect.flip(target(world({ config: withId(SEEDED.missing) }))),
        ).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: "bunny.jsonc",
        });
      }),
  );
});

describe("for a run given its file", () => {
  const SHOWN = "apps/my api/x.jsonc";

  test("targetSuffix: the id, --pull-zone and, bound, --config shell-quoted", () => {
    expect(targetSuffix({ id: 1001, "pull-zone": 7 }, Option.none())).toBe(
      " 1001 --pull-zone 7",
    );
    expect(targetSuffix({ id: 1001, "pull-zone": 7 }, Option.some(SHOWN))).toBe(
      " 1001 --pull-zone 7 --config 'apps/my api/x.jsonc'",
    );
    expect(targetSuffix({}, Option.some("x.jsonc"))).toBe(" --config x.jsonc");
  });

  effectTest(
    "bound, a named file that names no script: ConfigNamesNoScript, and the link in the working directory is not read",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: {
            path: `${ROOT}/${SHOWN}`,
            text: '{ "version": "2026-05-11", "apps": {} }',
          },
          link: `{"id":${IDS.alpha}}`,
        });
        const failure = yield* Effect.flip(target(w));
        expect(failure).toMatchObject({
          _tag: "ConfigNamesNoScript",
          path: SHOWN,
          argument: "positional",
        });
        expect(
          failure._tag === "ConfigNamesNoScript" &&
            configFlagErrors.ConfigNamesNoScript(failure).hint,
        ).toBe(
          "Run `bunny scripts link --config 'apps/my api/x.jsonc'`, or pass an id; `bunny scripts list` shows the ids.",
        );
      }),
  );
});

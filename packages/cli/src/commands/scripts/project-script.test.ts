import { describe, expect, test } from "bun:test";
import {
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigFile,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import {
  type ScriptId,
  ScriptLinkUnusable,
  ScriptNotFound,
} from "@bunny.net/scripting";
import { SEEDED } from "@bunny.net/scripting/testing";
import { Effect, Layer, Option } from "effect";
import { Output } from "@/core/effect/output.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { ConfigNamesNoScript, configFlagErrors } from "./config-flag.ts";
import {
  ConfiguredScriptNotFound,
  linkRefusalText,
  mergeLines,
  noScript,
  onNamedScript,
  projectScriptErrors,
  recordPicked,
  resolveProjectScript,
  ScriptsIdMissing,
} from "./project-script.ts";

/**
 * The one place the family's commands ask which script they mean, on the
 * in-memory services: every row of what a project with a `scripts`
 * section answers, what is written and removed, and every line said.
 */

const ROOT = "/work/project";
const FILE = `${ROOT}/bunny.jsonc`;
const LINK = `${ROOT}/.bunny/script.json`;
const config = (section: string) =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${section}\n}\n`;
const NO_ID = config('{\n    "main": "dist/index.js"\n  }');
const withId = (id: number) =>
  config(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);
/** A section the id cannot be put in: a comment opens on its line and closes below. */
const NO_PLACE = `{\n  "version": "2026-05-11",\n  "scripts": { /* opens\n  closes */\n    "main": "dist/index.js"\n  }\n}\n`;
const linkTo = (id: number) => `{"id":${id},"name":"a-name-never-printed"}`;

/** `effectTest` once per row, the row's first value in the name. */
const each =
  <Row extends readonly [string, ...ReadonlyArray<unknown>]>(
    rows: ReadonlyArray<Row>,
  ) =>
  (
    name: string,
    run: (...row: Row) => ReturnType<Parameters<typeof effectTest>[1]>,
  ): void => {
    for (const row of rows) {
      effectTest(name.replace("%s", row[0]), () => run(...row));
    }
  };

interface World {
  readonly cwd?: string;
  /** The text of `bunny.jsonc` at the root; none for a project with no file. */
  readonly config?: string;
  readonly unwritable?: string;
  /** The text of the link file beside it. */
  readonly link?: string;
  /** Done to the files once the configuration was read and before anything is written: another program's doing. */
  readonly afterRead?: (configs: Map<string, MemoryConfigFile>) => void;
  readonly arrange?: (files: MemoryFiles) => void;
  /** The file the run was given (`--config`), absolute, and its text when there is one. */
  readonly bound?: { readonly path: string; readonly file?: MemoryConfigFile };
}

const world = (options: World = {}) => {
  const cwd = options.cwd ?? ROOT;
  const files = new MemoryFiles(cwd);
  const configs = new Map<string, MemoryConfigFile>();
  if (options.config !== undefined) {
    configs.set(FILE, {
      text: options.config,
      ...(options.unwritable === undefined
        ? {}
        : { unwritable: options.unwritable }),
    });
  }
  if (options.link !== undefined) files.write(LINK, options.link, 0o600);
  options.arrange?.(files);
  const refusals: MemoryDirectoryRefusals = {};
  if (options.bound?.file !== undefined) {
    configs.set(options.bound.path, options.bound.file);
  }
  const held = memoryProjectConfig(configs, {
    cwd,
    ...(options.bound === undefined ? {} : { config: options.bound.path }),
  });
  const service: ProjectConfigService = {
    ...held,
    read: () =>
      Effect.tap(held.read(), () =>
        Effect.sync(() => options.afterRead?.(configs)),
      ),
  };
  const output = capturedOutput();
  const layer = Layer.mergeAll(
    Layer.succeed(ProjectConfig, service),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files, refusals)),
    Layer.succeed(Output, output.output),
  );
  const text = () => configs.get(FILE)?.text;
  return { files, configs, refusals, output, layer, text };
};

const resolve = (
  w: ReturnType<typeof world>,
  given: Option.Option<ScriptId> = Option.none(),
  options: Parameters<typeof resolveProjectScript>[1] = {},
) => Effect.provide(resolveProjectScript(given, options), w.layer);

/** The failure of a project that names no script, in the world it was resolved in; the resolution must have answered that it names none. */
const missing = (
  w: ReturnType<typeof world>,
  resolved: Effect.Effect.Success<ReturnType<typeof resolve>>,
  argument: "positional" | "flag" | "deploy",
) => {
  if (resolved.script._tag !== "unnamed") throw new Error("a script was named");
  return Effect.flip(noScript(resolved.script, argument)).pipe(
    Effect.provide(w.layer),
  );
};

const named = (
  id: ScriptId,
  from: "argument" | "link" | "configuration" | "merged",
  written: boolean,
) => expect.objectContaining({ _tag: "named", id, from, written });

describe("resolveProjectScript: a project with no configuration", () => {
  effectTest(
    "the id given, else the link's, else unnamed; nothing is said",
    () =>
      Effect.gen(function* () {
        const linked = world({ link: linkTo(SEEDED.gamma) });
        expect(
          (yield* resolve(linked, Option.some(SEEDED.alpha))).script,
        ).toEqual(named(SEEDED.alpha, "argument", false));
        expect((yield* resolve(linked)).script).toEqual(
          named(SEEDED.gamma, "link", false),
        );
        const bare = world();
        const unnamed = yield* resolve(bare);
        expect(unnamed.script).toEqual({
          _tag: "unnamed",
          remember: "here",
          creation: Option.none(),
          links: "counted",
        });
        expect((yield* missing(bare, unnamed, "positional"))._tag).toBe(
          "NoLinkedScript",
        );
        expect(linked.output.lines()).toEqual([]);
        // The link is left as it was.
        expect(linked.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
      }),
  );

  effectTest(
    "a bunny.jsonc with no scripts section is no configuration: the link is used and the file is not written",
    () =>
      Effect.gen(function* () {
        const text = '{\n  "version": "2026-05-11"\n}\n';
        const w = world({ config: text, link: linkTo(SEEDED.gamma) });
        const resolved = yield* resolve(w);
        expect(resolved.script).toEqual(named(SEEDED.gamma, "link", false));
        expect(Option.isNone(resolved.configuration)).toBe(true);
        expect(w.text()).toBe(text);
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
      }),
  );
});

describe("resolveProjectScript: a project with a scripts section", () => {
  effectTest(
    "an id given wins: the link is not looked at, nothing is written, nothing said",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        // A read of the link would fail: it is not made.
        w.refusals.read = "EACCES";
        const resolved = yield* resolve(w, Option.some(SEEDED.beta));
        expect(resolved.script).toEqual(named(SEEDED.beta, "argument", false));
        expect(w.text()).toBe(NO_ID);
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "the section's id is the script: the link beside it, which names another, is not looked at",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: withId(SEEDED.alpha),
          link: linkTo(SEEDED.gamma),
        });
        w.refusals.read = "EACCES";
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.alpha, "configuration", true),
        );
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "no id and a link beside the file: the id is written first in the section, the link file removed, and one line says both",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.gamma, "merged", true),
        );
        expect(w.text()).toBe(withId(SEEDED.gamma));
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.output.lines()).toEqual([
          {
            channel: "success",
            text: `Wrote scripts.id ${SEEDED.gamma} to bunny.jsonc and removed .bunny/script.json. Commit bunny.jsonc.`,
          },
        ]);
      }),
  );

  effectTest(
    "with merge off, the link's script is used and nothing is written or removed (delete's)",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        expect(
          (yield* resolve(w, Option.none(), { merge: false })).script,
        ).toEqual(named(SEEDED.gamma, "link", false));
        expect(w.text()).toBe(NO_ID);
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "written, and the link cannot be removed: the success line without the removal, then a warning with the system's code",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        w.refusals.remove = "EPERM";
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.gamma, "merged", true),
        );
        expect(w.text()).toBe(withId(SEEDED.gamma));
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([
          {
            channel: "success",
            text: `Wrote scripts.id ${SEEDED.gamma} to bunny.jsonc. Commit it.`,
          },
          {
            channel: "warn",
            text: "Could not remove .bunny/script.json (EPERM). It is no longer read: remove it.",
          },
        ]);
      }),
  );

  effectTest(
    "the file names that script by the time of the write: nothing is written or said, and the link is removed",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          link: linkTo(SEEDED.gamma),
          afterRead: (configs) =>
            configs.set(FILE, { text: withId(SEEDED.gamma) }),
        });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.gamma, "merged", true),
        );
        expect(w.text()).toBe(withId(SEEDED.gamma));
        expect(w.files.read(LINK)).toBeUndefined();
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "the file names another script by the time of the write: the file's script is used, the link is left, and a warning names both",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          link: linkTo(SEEDED.gamma),
          afterRead: (configs) =>
            configs.set(FILE, { text: withId(SEEDED.beta) }),
        });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.beta, "configuration", true),
        );
        expect(w.text()).toBe(withId(SEEDED.beta));
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([
          {
            channel: "warn",
            text: `bunny.jsonc names script ${SEEDED.beta}, and .bunny/script.json names script ${SEEDED.gamma}. Using ${SEEDED.beta}; remove .bunny/script.json.`,
          },
        ]);
      }),
  );

  effectTest(
    "an id that cannot be placed: the link's script is used, both files are left, and the warning says what to add",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_PLACE, link: linkTo(SEEDED.gamma) });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.gamma, "link", false),
        );
        expect(w.text()).toBe(NO_PLACE);
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([
          {
            channel: "warn",
            text: `Could not add scripts.id to bunny.jsonc: a comment is where it would go. Add "id": ${SEEDED.gamma} to the scripts section by hand; .bunny/script.json is used until then.`,
          },
        ]);
      }),
  );

  effectTest(
    "a write the system refuses: the link's script is used, both files are left, and the warning carries the code",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          unwritable: "EROFS",
          link: linkTo(SEEDED.gamma),
        });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.gamma, "link", false),
        );
        expect(w.text()).toBe(NO_ID);
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([
          {
            channel: "warn",
            text: `Could not write scripts.id to bunny.jsonc (EROFS). Check the file, then add "id": ${SEEDED.gamma} to the scripts section by hand; .bunny/script.json is used until then.`,
          },
        ]);
      }),
  );

  each([
    ["the kind alone, as init writes it", '{\n  "scriptType": 1\n}\n'],
    ["not JSON", "not json\n"],
    ["an id no script can have", '{"id":0}'],
  ])(
    "a link file that names no script (%s) is no link: unnamed, remembered in the configuration, and the file is left",
    (_name, link) =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link });
        const resolved = yield* resolve(w);
        expect(resolved.script).toMatchObject({
          _tag: "unnamed",
          creation: Option.none(),
        });
        expect(
          resolved.script._tag === "unnamed" &&
            resolved.script.remember !== "here" &&
            resolved.script.remember.configuration.path,
        ).toBe("bunny.jsonc");
        expect(yield* missing(w, resolved, "flag")).toEqual(
          new ScriptsIdMissing({
            path: "bunny.jsonc",
            argument: "flag",
            config: Option.none(),
          }),
        );
        expect(w.files.read(LINK)?.content).toBe(link);
        expect(w.text()).toBe(NO_ID);
      }),
  );

  effectTest(
    "no id, no link, and a name: unnamed, with the script to create, standalone when the section does not say",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: config('{\n    "name": "my-script"\n  }'),
        });
        const resolved = yield* resolve(w);
        expect(resolved.script).toMatchObject({
          _tag: "unnamed",
          creation: Option.some({ name: "my-script", kind: "standalone" }),
        });
      }),
  );

  effectTest(
    "a link that the system will not read fails the command with the link, the file and the code: it never reads as no link",
    () =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, link: linkTo(SEEDED.gamma) });
        w.refusals.read = "EACCES";
        const failure = yield* Effect.flip(resolve(w));
        expect(failure).toEqual(
          new ScriptLinkUnusable({
            link: ".bunny/script.json",
            path: "bunny.jsonc",
            reason: { kind: "unavailable", code: "EACCES" },
          }),
        );
        expect(w.text()).toBe(NO_ID);
        // Control: the same project without the refusal merges.
        w.refusals.read = undefined;
        expect((yield* resolve(w)).script._tag).toBe("named");
      }),
  );

  each<
    readonly [
      string,
      (files: MemoryFiles) => void,
      "link" | "directory-link" | "not-file" | "too-long",
    ]
  >([
    [
      "a symbolic link",
      (files: MemoryFiles) => {
        files.write(`${ROOT}/elsewhere.json`, linkTo(SEEDED.gamma));
        files.link(LINK, `${ROOT}/elsewhere.json`);
      },
      "link",
    ],
    [
      "a directory",
      (files: MemoryFiles) => files.write(`${LINK}/keep`, ""),
      "not-file",
    ],
    [
      "a plain file in a state directory that is a link",
      (files: MemoryFiles) => {
        files.write(`${ROOT}/state/script.json`, linkTo(SEEDED.gamma));
        files.link(`${ROOT}/.bunny`, `${ROOT}/state`);
      },
      "directory-link",
    ],
    [
      "longer than the limit",
      (files: MemoryFiles) =>
        files.write(LINK, `${linkTo(SEEDED.gamma)}${" ".repeat(65536)}`),
      "too-long",
    ],
  ])(
    "a link that is %s fails the command, and nothing it leads to is touched",
    (_name, arrange, why) =>
      Effect.gen(function* () {
        const w = world({ config: NO_ID, arrange });
        const failure = yield* Effect.flip(resolve(w));
        expect(failure).toEqual(
          new ScriptLinkUnusable({
            link: ".bunny/script.json",
            path: "bunny.jsonc",
            reason: { kind: "not-plain", why },
          }),
        );
        expect(w.text()).toBe(NO_ID);
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "a file where the state directory should be holds no link: unnamed",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: NO_ID,
          arrange: (files) => files.write(`${ROOT}/.bunny`, "a file"),
        });
        expect((yield* resolve(w)).script._tag).toBe("unnamed");
      }),
  );
});

describe("resolveProjectScript: from a directory below the file", () => {
  const BELOW = `${ROOT}/packages/b`;
  const NEARER = `${BELOW}/.bunny/script.json`;

  effectTest(
    "the file above names the script: `Using` says the file and the script; the nearer link is not looked at",
    () =>
      Effect.gen(function* () {
        const w = world({
          cwd: BELOW,
          config: withId(SEEDED.alpha),
          arrange: (files) => files.write(NEARER, linkTo(SEEDED.gamma)),
        });
        expect((yield* resolve(w)).script).toEqual(
          named(SEEDED.alpha, "configuration", true),
        );
        expect(w.output.lines()).toEqual([
          {
            channel: "info",
            text: `Using ../../bunny.jsonc (script ${SEEDED.alpha})`,
          },
        ]);
      }),
  );

  effectTest(
    "the file above names none and only a nearer link does: unnamed, and neither file is touched",
    () =>
      Effect.gen(function* () {
        const w = world({
          cwd: BELOW,
          config: NO_ID,
          arrange: (files) => files.write(NEARER, linkTo(SEEDED.gamma)),
        });
        const resolved = yield* resolve(w);
        expect(resolved.script._tag).toBe("unnamed");
        expect(yield* missing(w, resolved, "positional")).toEqual(
          new ScriptsIdMissing({
            path: "../../bunny.jsonc",
            argument: "positional",
            config: Option.none(),
          }),
        );
        expect(w.text()).toBe(NO_ID);
        expect(w.files.read(NEARER)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "a merge from below: `Using` carries no id, since the file does not name the script until the next line; both paths read from where the person is",
    () =>
      Effect.gen(function* () {
        const w = world({
          cwd: BELOW,
          config: NO_ID,
          link: linkTo(SEEDED.gamma),
        });
        yield* resolve(w);
        expect(w.output.lines()).toEqual([
          { channel: "info", text: "Using ../../bunny.jsonc" },
          {
            channel: "success",
            text: `Wrote scripts.id ${SEEDED.gamma} to ../../bunny.jsonc and removed ../../.bunny/script.json. Commit ../../bunny.jsonc.`,
          },
        ]);
      }),
  );

  effectTest(
    "the same where the id is not placed: `Using` with no id, then the warning; never a line that says the file names the script",
    () =>
      Effect.gen(function* () {
        const w = world({
          cwd: BELOW,
          config: NO_PLACE,
          link: linkTo(SEEDED.gamma),
        });
        yield* resolve(w);
        expect(w.output.lines().map((line) => line.text)).toEqual([
          "Using ../../bunny.jsonc",
          `Could not add scripts.id to ../../bunny.jsonc: a comment is where it would go. Add "id": ${SEEDED.gamma} to the scripts section by hand; ../../.bunny/script.json is used until then.`,
        ]);
      }),
  );

  effectTest(
    "a link used without being written (delete's), from below: `Using` with no id, since the file does not name the script",
    () =>
      Effect.gen(function* () {
        const w = world({
          cwd: BELOW,
          config: NO_ID,
          link: linkTo(SEEDED.gamma),
        });
        yield* resolve(w, Option.none(), { merge: false });
        expect(w.output.lines()).toEqual([
          { channel: "info", text: "Using ../../bunny.jsonc" },
        ]);
      }),
  );

  effectTest(
    "an id typed: no `Using` line, unless the command takes more than the script from the file (deploy)",
    () =>
      Effect.gen(function* () {
        const quiet = world({ cwd: BELOW, config: withId(SEEDED.alpha) });
        yield* resolve(quiet, Option.some(SEEDED.beta));
        expect(quiet.output.lines()).toEqual([]);
        const deploy = world({ cwd: BELOW, config: withId(SEEDED.alpha) });
        yield* resolve(deploy, Option.some(SEEDED.beta), { using: "always" });
        expect(deploy.output.lines()).toEqual([
          { channel: "info", text: "Using ../../bunny.jsonc" },
        ]);
      }),
  );

  effectTest("a link unusable above is named as it reads from below", () =>
    Effect.gen(function* () {
      const w = world({
        cwd: BELOW,
        config: NO_ID,
        arrange: (files) => files.write(`${LINK}/keep`, ""),
      });
      expect(yield* Effect.flip(resolve(w))).toMatchObject({
        link: "../../.bunny/script.json",
        path: "../../bunny.jsonc",
      });
    }),
  );
});

describe("a bunny.jsonc that cannot be read as one", () => {
  const BROKEN = '{\n  "scripts": \n';

  effectTest(
    "with no id given it fails the resolution: whether it names a script cannot be known",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(resolve(world({ config: BROKEN })));
        expect(failure._tag).toBe("ScriptsConfigInvalid");
      }),
  );

  effectTest(
    "with an id given it is passed over: the id is the script, as in a project with no configuration, and nothing is said or written",
    () =>
      Effect.gen(function* () {
        const w = world({ config: BROKEN, link: linkTo(SEEDED.gamma) });
        const resolved = yield* resolve(w, Option.some(SEEDED.alpha));
        expect(resolved.script).toEqual(named(SEEDED.alpha, "argument", false));
        expect(Option.isNone(resolved.configuration)).toBe(true);
        expect(w.text()).toBe(BROKEN);
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        expect(w.output.lines()).toEqual([]);
      }),
  );

  effectTest(
    "a file the system will not read: the same three rows, with the system's failure in place of the reader's",
    () =>
      Effect.gen(function* () {
        const unreadable = () => {
          const w = world();
          w.configs.set(FILE, { unreadable: "EACCES" });
          return w;
        };
        expect(yield* Effect.flip(resolve(unreadable()))).toMatchObject({
          _tag: "ProjectFileUnavailable",
          code: "EACCES",
          path: "bunny.jsonc",
        });
        const passed = yield* resolve(unreadable(), Option.some(SEEDED.alpha));
        expect(passed.script).toEqual(named(SEEDED.alpha, "argument", false));
        expect(Option.isNone(passed.configuration)).toBe(true);
        expect(
          (yield* Effect.flip(
            resolve(unreadable(), Option.some(SEEDED.alpha), {
              file: "needed",
            }),
          ))._tag,
        ).toBe("ProjectFileUnavailable");
      }),
  );

  effectTest(
    "a command that takes more than the script from the file (deploy) fails on it with an id given too",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          resolve(world({ config: BROKEN }), Option.some(SEEDED.alpha), {
            file: "needed",
          }),
        );
        expect(failure._tag).toBe("ScriptsConfigInvalid");
        // Control: the same call beside a file that reads goes through.
        expect(
          (yield* resolve(world({ config: NO_ID }), Option.some(SEEDED.alpha), {
            file: "needed",
          })).script._tag,
        ).toBe("named");
      }),
  );
});

describe("onNamedScript: a script that does not exist", () => {
  const missing = (field?: string) =>
    Effect.fail(
      new ScriptNotFound({
        id: SEEDED.missing,
        ...(field === undefined ? {} : { field }),
      }),
    );
  /** How the script came to be resolved, and whether the failure names the file. */
  const rows: ReadonlyArray<
    readonly [string, World, Option.Option<ScriptId>, boolean]
  > = [
    [
      "typed, beside a section",
      { config: NO_ID },
      Option.some(SEEDED.missing),
      false,
    ],
    [
      "typed, and the section names the same",
      { config: withId(SEEDED.missing) },
      Option.some(SEEDED.missing),
      false,
    ],
    [
      "the link's, in a project with no section",
      { link: linkTo(SEEDED.missing) },
      Option.none(),
      false,
    ],
    ["the section's", { config: withId(SEEDED.missing) }, Option.none(), true],
    [
      "a link's, merged and written",
      { config: NO_ID, link: linkTo(SEEDED.missing) },
      Option.none(),
      true,
    ],
    [
      "a link's, the file naming it already",
      {
        config: NO_ID,
        link: linkTo(SEEDED.missing),
        afterRead: (configs) =>
          configs.set(FILE, { text: withId(SEEDED.missing) }),
      },
      Option.none(),
      true,
    ],
    [
      "the file's, found where a link named another",
      {
        config: NO_ID,
        link: linkTo(SEEDED.gamma),
        afterRead: (configs) =>
          configs.set(FILE, { text: withId(SEEDED.missing) }),
      },
      Option.none(),
      true,
    ],
    [
      "a link's that could not be placed",
      { config: NO_PLACE, link: linkTo(SEEDED.missing) },
      Option.none(),
      false,
    ],
    [
      "a link's that could not be written",
      { config: NO_ID, unwritable: "EROFS", link: linkTo(SEEDED.missing) },
      Option.none(),
      false,
    ],
  ];

  for (const field of [undefined, "ScriptId"]) {
    each(rows)(
      `${field === undefined ? "without" : "with"} the API's field: %s`,
      (_name, options, given, rewrapped) =>
        Effect.gen(function* () {
          const resolved = yield* resolve(world(options), given);
          const failure = yield* Effect.flip(
            onNamedScript(resolved)(missing(field)),
          );
          const cause = new ScriptNotFound({
            id: SEEDED.missing,
            ...(field === undefined ? {} : { field }),
          });
          expect(failure).toEqual(
            rewrapped
              ? new ConfiguredScriptNotFound({ cause, path: "bunny.jsonc" })
              : cause,
          );
        }),
    );
  }

  effectTest(
    "another script's absence, and any other failure, pass as they are; a success too",
    () =>
      Effect.gen(function* () {
        const resolved = yield* resolve(
          world({ config: withId(SEEDED.alpha) }),
        );
        const other = new ScriptNotFound({ id: SEEDED.missing });
        expect(
          yield* Effect.flip(onNamedScript(resolved)(Effect.fail(other))),
        ).toBe(other);
        expect(
          yield* Effect.flip(onNamedScript(resolved)(Effect.fail("else"))),
        ).toBe("else");
        expect(yield* onNamedScript(resolved)(Effect.succeed(1))).toBe(1);
      }),
  );
});

describe("recordPicked: a script picked in a project with a scripts section", () => {
  const picked = (options: World) =>
    Effect.gen(function* () {
      const w = world(options);
      const resolved = yield* resolve(w);
      const configuration = Option.getOrThrow(resolved.configuration);
      yield* Effect.provide(recordPicked(configuration, SEEDED.alpha), w.layer);
      return w;
    });

  effectTest("written: the id is in the file, and one line says so", () =>
    Effect.gen(function* () {
      const w = yield* picked({ config: NO_ID });
      expect(w.text()).toBe(withId(SEEDED.alpha));
      expect(w.output.lines()).toEqual([
        {
          channel: "success",
          text: `Wrote scripts.id ${SEEDED.alpha} to bunny.jsonc. Commit it.`,
        },
      ]);
    }),
  );

  effectTest("the file names it by then: nothing written, nothing said", () =>
    Effect.gen(function* () {
      const w = yield* picked({
        config: NO_ID,
        afterRead: (configs) =>
          configs.set(FILE, { text: withId(SEEDED.alpha) }),
      });
      expect(w.output.lines()).toEqual([]);
    }),
  );

  effectTest(
    "the file names another by then: it is not changed, and a warning says which",
    () =>
      Effect.gen(function* () {
        const w = yield* picked({
          config: NO_ID,
          afterRead: (configs) =>
            configs.set(FILE, { text: withId(SEEDED.beta) }),
        });
        expect(w.text()).toBe(withId(SEEDED.beta));
        expect(w.output.lines()).toEqual([
          {
            channel: "warn",
            text: `bunny.jsonc now names script ${SEEDED.beta}; it was not changed.`,
          },
        ]);
      }),
  );

  effectTest(
    "not placed, and a refused write: the two warnings, with no link in them",
    () =>
      Effect.gen(function* () {
        const held = yield* picked({ config: NO_PLACE });
        expect(held.text()).toBe(NO_PLACE);
        expect(held.output.lines().map((line) => line.text)).toEqual([
          `Could not add scripts.id to bunny.jsonc: a comment is where it would go. Add "id": ${SEEDED.alpha} to the scripts section by hand.`,
        ]);
        const refused = yield* picked({ config: NO_ID, unwritable: "EACCES" });
        expect(refused.text()).toBe(NO_ID);
        expect(refused.output.lines().map((line) => line.text)).toEqual([
          `Could not write scripts.id to bunny.jsonc (EACCES). Check the file, then add "id": ${SEEDED.alpha} to the scripts section by hand.`,
        ]);
      }),
  );
});

describe("the sentences", () => {
  test("a link's refusal is the system's code or one of four sentences", () => {
    expect(linkRefusalText({ kind: "unavailable", code: "EACCES" })).toBe(
      "EACCES",
    );
    expect(
      (["link", "directory-link", "not-file", "too-long"] as const).map((why) =>
        linkRefusalText({ kind: "not-plain", why }),
      ),
    ).toEqual([
      "it is a symbolic link",
      ".bunny is a symbolic link",
      "it is not a file",
      "it is larger than 64 KiB",
    ]);
  });

  test("a section with a name and no id keeps the sentence's start and says the name; the hint offers create where the command does, by how it takes an id, in the file's directory (this directory, the directory above, or its path)", () => {
    const of = (
      argument: "positional" | "flag" | "deploy",
      offersCreate: boolean,
      path = "bunny.jsonc",
    ) =>
      projectScriptErrors.ScriptsIdMissing(
        new ScriptsIdMissing({
          path,
          argument,
          named: { name: "my\u001bscript", offersCreate },
          config: Option.none(),
        }),
      );
    expect(of("positional", true)).toEqual({
      message:
        'bunny.jsonc names no script: it has scripts.name "my\\u001bscript" and no scripts.id.',
      hint: "Run `bunny scripts create` in this directory to create it and write its id, or set scripts.id in bunny.jsonc, or pass an id; `bunny scripts list` shows the ids.",
    });
    expect(of("flag", true, "../../bunny.jsonc").hint).toBe(
      "Run `bunny scripts create` in ../.. to create it and write its id, or set scripts.id in ../../bunny.jsonc, or pass --id; `bunny scripts list` shows the ids.",
    );
    // The directory just above, in words.
    expect(of("flag", true, "../bunny.jsonc").hint).toBe(
      "Run `bunny scripts create` in the directory above to create it and write its id, or set scripts.id in ../bunny.jsonc, or pass --id; `bunny scripts list` shows the ids.",
    );
    // `delete` offers nothing to create; `deploy` keeps its own hint.
    expect(of("positional", false).hint).toBe(
      "Set scripts.id in it, or pass an id; `bunny scripts list` shows the ids.",
    );
    expect(of("deploy", true).hint).toBe(
      "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id. A link is read only from the directory of that file.",
    );
  });

  test("a project that names no script: one message, and a hint by how the command takes an id", () => {
    const of = (argument: "positional" | "flag" | "deploy") =>
      projectScriptErrors.ScriptsIdMissing(
        new ScriptsIdMissing({
          path: "bunny.jsonc",
          argument,
          config: Option.none(),
        }),
      );
    expect(of("positional")).toEqual({
      message: "bunny.jsonc names no script.",
      hint: "Set scripts.id in it, or pass an id; `bunny scripts list` shows the ids.",
    });
    expect(of("flag").hint).toBe(
      "Set scripts.id in it, or pass --id; `bunny scripts list` shows the ids.",
    );
    expect(of("deploy").hint).toBe(
      "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id. A link is read only from the directory of that file.",
    );
  });

  test("a link that cannot be used: what is wrong with it, and the same hint for all", () => {
    const of = (reason: ScriptLinkUnusable["reason"]) =>
      projectScriptErrors.ScriptLinkUnusable(
        new ScriptLinkUnusable({
          link: ".bunny/script.json",
          path: "bunny.jsonc",
          reason,
        }),
      );
    expect(of({ kind: "unavailable", code: "EACCES" })).toEqual({
      message: "Could not read .bunny/script.json (EACCES).",
      hint: "Remove it, or set scripts.id in bunny.jsonc.",
    });
    expect(of({ kind: "not-plain", why: "link" })).toEqual({
      message: ".bunny/script.json cannot be used: it is a symbolic link.",
      hint: "Remove it, or set scripts.id in bunny.jsonc.",
    });
  });

  test("the file names the script already and the link cannot be removed: nothing but the warning about the link", () => {
    expect(
      mergeLines(
        {
          kind: "already",
          id: SEEDED.alpha,
          link: {
            removed: false,
            reason: { kind: "not-plain", why: "directory-link" },
          },
        },
        "p",
        "l",
      ),
    ).toEqual([
      [
        "warn",
        "Could not remove l (.bunny is a symbolic link). It is no longer read: remove it.",
      ],
    ]);
    expect(
      mergeLines(
        { kind: "already", id: SEEDED.alpha, link: { removed: true } },
        "p",
        "l",
      ),
    ).toEqual([]);
  });
});

describe("resolveProjectScript and noScript, for a run given its file", () => {
  const NAMED = `${ROOT}/apps/my api/x.jsonc`;
  const SHOWN = "apps/my api/x.jsonc";
  const APPS_ONLY = '{\n  "version": "2026-05-11",\n  "apps": {}\n}\n';

  effectTest(
    "a typed id passes over a named file that does not parse, a dangling one and a non-file, not over a missing one or a directory",
    () =>
      Effect.gen(function* () {
        for (const file of [
          { text: "{ not json" },
          { link: "nowhere.jsonc" },
          { unreadable: "EINVAL" },
        ] as const) {
          const w = world({ bound: { path: NAMED, file } });
          expect((yield* resolve(w, Option.some(SEEDED.alpha))).script).toEqual(
            named(SEEDED.alpha, "argument", false),
          );
        }
        const missing = world({ bound: { path: NAMED } });
        expect(
          yield* Effect.flip(resolve(missing, Option.some(SEEDED.alpha))),
        ).toMatchObject({
          _tag: "ScriptsConfigNotAFile",
          path: SHOWN,
          found: "nothing",
        });
        const directory = world({
          bound: { path: `${ROOT}/apps/api` },
          arrange: () => undefined,
        });
        directory.configs.set(`${ROOT}/apps/api/keep`, { text: "" });
        expect(
          yield* Effect.flip(resolve(directory, Option.some(SEEDED.alpha))),
        ).toMatchObject({
          _tag: "ScriptsConfigNotAFile",
          path: "apps/api",
          found: "directory",
        });
      }),
  );

  effectTest(
    "bound, no script: ConfigNamesNoScript, with --id, an id, and deploy's --id; the link in the working directory is not read",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: { path: NAMED, file: { text: APPS_ONLY } },
          link: linkTo(SEEDED.gamma),
        });
        const resolved = yield* resolve(w);
        expect(resolved.script).toEqual({
          _tag: "unnamed",
          remember: "here",
          creation: Option.none(),
          links: "ignored",
        });
        const hints = {
          positional: "pass an id",
          flag: "pass --id",
          deploy: "pass --id",
        } as const;
        for (const argument of ["positional", "flag", "deploy"] as const) {
          const failure = yield* missing(w, resolved, argument);
          expect(failure).toEqual(
            new ConfigNamesNoScript({
              path: SHOWN,
              argument,
              config: Option.some(SHOWN),
            }),
          );
          if (failure instanceof ConfigNamesNoScript) {
            expect(configFlagErrors.ConfigNamesNoScript(failure)).toEqual({
              message: `${SHOWN} names no script.`,
              hint: `Run \`bunny scripts link --config 'apps/my api/x.jsonc'\`, or ${hints[argument]}; \`bunny scripts list\` shows the ids.`,
            });
          }
        }
        expect(w.files.read(LINK)?.content).toBe(linkTo(SEEDED.gamma));
        // Unbound, the same world reads the link.
        const unbound = world({ link: linkTo(SEEDED.gamma) });
        expect((yield* resolve(unbound)).script).toEqual(
          named(SEEDED.gamma, "link", false),
        );
      }),
  );

  effectTest(
    "bound: a section with scripts.name and no id offers create --config",
    () =>
      Effect.gen(function* () {
        const w = world({
          bound: {
            path: NAMED,
            file: { text: config('{\n    "name": "my-script"\n  }') },
          },
        });
        const resolved = yield* resolve(w);
        const failure = yield* missing(w, resolved, "flag");
        expect(failure).toEqual(
          new ScriptsIdMissing({
            path: SHOWN,
            argument: "flag",
            named: { name: "my-script", offersCreate: true },
            config: Option.some(SHOWN),
          }),
        );
        if (failure instanceof ScriptsIdMissing) {
          expect(projectScriptErrors.ScriptsIdMissing(failure)).toEqual({
            message: `${SHOWN} names no script: it has scripts.name "my-script" and no scripts.id.`,
            hint: "Run `bunny scripts create --config 'apps/my api/x.jsonc'` to create it and write its id, or set scripts.id in apps/my api/x.jsonc, or pass --id; `bunny scripts list` shows the ids.",
          });
        }
      }),
  );

  test("bound: deploy's ScriptsIdMissing hint drops the link sentence", () => {
    expect(
      projectScriptErrors.ScriptsIdMissing(
        new ScriptsIdMissing({
          path: SHOWN,
          argument: "deploy",
          config: Option.some(SHOWN),
        }),
      ),
    ).toEqual({
      message: `${SHOWN} names no script.`,
      hint: "Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id.",
    });
  });

  effectTest("unbound: NoLinkedScript as today", () =>
    Effect.gen(function* () {
      const w = world();
      const failure = yield* missing(w, yield* resolve(w), "positional");
      expect(failure._tag).toBe("NoLinkedScript");
    }),
  );

  effectTest(
    "bound: the Using line escapes a path given with a character that is not seen",
    () =>
      Effect.gen(function* () {
        const hidden = `${ROOT}/apps/a\u200bb/x.jsonc`;
        const w = world({
          bound: { path: hidden, file: { text: withId(SEEDED.alpha) } },
        });
        yield* resolve(w);
        expect(w.output.lines()).toEqual([
          {
            channel: "info",
            text: `Using "apps/a\\u{200b}b/x.jsonc" (script ${SEEDED.alpha})`,
          },
        ]);
      }),
  );

  effectTest(
    "bound: ScriptsIdMissing names a path given with a character that is not seen escaped, in its message and in its hint",
    () =>
      Effect.gen(function* () {
        const hidden = `${ROOT}/apps/a\u200bb/x.jsonc`;
        const w = world({
          bound: {
            path: hidden,
            file: { text: config('{\n    "name": "my-script"\n  }') },
          },
        });
        const resolved = yield* resolve(w);
        const failure = yield* missing(w, resolved, "flag");
        expect(failure).toBeInstanceOf(ScriptsIdMissing);
        if (failure instanceof ScriptsIdMissing) {
          const shown = '"apps/a\\u{200b}b/x.jsonc"';
          expect(projectScriptErrors.ScriptsIdMissing(failure)).toEqual({
            message: `${shown} names no script: it has scripts.name "my-script" and no scripts.id.`,
            hint: `Run \`bunny scripts create --config '${shown}'\` to create it and write its id, or set scripts.id in ${shown}, or pass --id; \`bunny scripts list\` shows the ids.`,
          });
        }
      }),
  );
});

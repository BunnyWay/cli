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
  type ExistingNotWrittenReason,
  type ListedScript,
  type Script,
  ScriptRepository,
  type ScriptRepositoryService,
} from "@bunny.net/scripting";
import {
  type MemoryAccount,
  memoryScriptRepository,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Either, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { liveProjectConfig } from "@/core/effect/host/project-config.ts";
import { liveProjectDirectory } from "@/core/effect/host/project-directory.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { inOneOrder } from "@/core/effect/testing/in-one-order.ts";
import {
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { type LinkArgs, runLink } from "./link.ts";
import {
  DnsScriptNotLinked,
  dnsNotLinkedLine,
  LinkNotRecorded,
  LinkRefused,
  type LinkRefusedReason,
  linkErrors,
  notRecordedLine,
  offerQuestion,
  offerRefusedLine,
} from "./link-record.ts";
import { selectScript } from "./select-script.ts";

/** `link` records the script in the working directory's `bunny.jsonc`, and writes no link file: every starting state, every refusal before the login, every write that did not happen, and what is read back. */

const ROOT = "/work/project";
const FILE = `${ROOT}/bunny.jsonc`;
const ABOVE = "/work/bunny.jsonc";
const LINK = `${ROOT}/.bunny/script.json`;
const LINK_ABOVE = "/work/.bunny/script.json";

const VERSION = '"version": "2026-05-11"';
const section = (body: string) => `{\n  ${VERSION},\n  "scripts": ${body}\n}\n`;
const NO_SECTION = `{\n  ${VERSION}\n}\n`;
const EMPTY_SECTION = section("{}");
const NAMED = section(
  '{\n    "name": "site",\n    "main": "dist/index.js"\n  }',
);
const withId = (id: number) =>
  section(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);
const BROKEN = '{\n  "scripts": \n';
const APPS_ONLY = `{\n  // the app\n  ${VERSION},\n  "app": {\n    "name": "shop"\n  }\n}\n`;
const COMMENT_IN_THE_WAY = `{\n  ${VERSION} // pinned\n}\n`;
const LINKED_GAMMA = '{"id":1003,"name":"gamma-bare","scriptType":1}';

/** The file `link --id 1001` makes, byte for byte. */
const MADE_ALPHA = `{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n`;
const MADE_BETA = `{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  ${VERSION},\n  "scripts": {\n    "id": 1002,\n    "name": "beta-middleware",\n    "type": "middleware"\n  }\n}\n`;
const ADDED_ALPHA = `{\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n`;
const FILLED_EMPTY = `{\n  ${VERSION},\n  "scripts": {"id": 1001, "name": "alpha-standalone", "type": "standalone"}\n}\n`;
const FILLED_NAMED = `{\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "type": "standalone",\n    "name": "site",\n    "main": "dist/index.js"\n  }\n}\n`;
const APPS_WITH_BETA = `{\n  // the app\n  ${VERSION},\n  "app": {\n    "name": "shop"\n  },\n  "scripts": {\n    "id": 1002,\n    "name": "beta-middleware",\n    "type": "middleware"\n  }\n}\n`;

const FETCHING = "Fetching Edge Script...";
const FETCHED = [`started ${FETCHING}`, `ended ${FETCHING}`];
const LINKED_ALPHA_LINE = "success: Linked to alpha-standalone (1001).";

interface WorldOptions {
  readonly configs?: Record<string, MemoryConfigFile>;
  /** The link file here, and above. */
  readonly link?: string;
  readonly linkAbove?: string;
  /** Anything else to plant in the tree of `.bunny` files. */
  readonly plant?: (files: MemoryFiles) => void;
  readonly loggedIn?: boolean;
  readonly account?: MemoryAccount;
  readonly answers?: (
    listed: ReadonlyArray<ListedScript>,
  ) => ReadonlyArray<ScriptedAnswer>;
  readonly refusals?: MemoryDirectoryRefusals;
  /** The system's code for refusing to make a file in the working directory, asked on every call. */
  readonly uncreatable?: () => string | undefined;
  /** Run as the script is fetched or listed: after the directory was judged, before the write. */
  readonly whenFetched?: (configs: Map<string, MemoryConfigFile>) => void;
  /** What the API answers in place of the script asked for. */
  readonly answered?: (script: Script) => Script;
  /** The file the run was given (`--config`), absolute. */
  readonly config?: string;
}

const world = (options: WorldOptions = {}) => {
  const configs = new Map(Object.entries(options.configs ?? {}));
  const files = new MemoryFiles(ROOT);
  if (options.link !== undefined) files.write(LINK, options.link, 0o600);
  if (options.linkAbove !== undefined) {
    files.write(LINK_ABOVE, options.linkAbove, 0o600);
  }
  options.plant?.(files);
  const held = memoryScriptRepository(options.account ?? seededAccount());
  const listed = Effect.runSync(Effect.orDie(held.list));
  let requests = 0;
  const counted = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.zipRight(
      Effect.sync(() => {
        requests += 1;
        options.whenFetched?.(configs);
      }),
      effect,
    );
  const repository: ScriptRepositoryService = {
    ...held,
    list: counted(Effect.succeed(listed)),
    get: (id) =>
      counted(
        Effect.map(held.get(id), options.answered ?? ((script) => script)),
      ),
  };
  const captured = capturedOutput();
  const progress = recordingProgress();
  // Every line, with how many step events had been recorded when it was printed.
  const lines: Array<readonly [string, number]> = [];
  const placed =
    (channel: keyof typeof captured.output) =>
    (text = ""): Effect.Effect<void> =>
      Effect.zipRight(
        Effect.sync(
          () =>
            void lines.push([`${channel}: ${text}`, progress.events().length]),
        ),
        captured.output[channel](text),
      );
  const prompt = scriptedPrompt(options.answers?.(listed) ?? []);
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, repository),
    Layer.succeed(
      ProjectConfig,
      memoryProjectConfig(configs, {
        cwd: ROOT,
        uncreatable: options.uncreatable ?? (() => undefined),
        ...(options.config === undefined ? {} : { config: options.config }),
      }),
    ),
    Layer.succeed(
      ProjectDirectory,
      memoryProjectDirectory(files, options.refusals ?? {}),
    ),
    Layer.succeed(Output, {
      log: placed("log"),
      info: placed("info"),
      success: placed("success"),
      warn: placed("warn"),
      error: placed("error"),
      dim: placed("dim"),
      accent: placed("accent"),
      debug: placed("debug"),
    }),
    Layer.succeed(Prompt, prompt.prompt),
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
  return {
    configs,
    files,
    layer,
    prompt,
    requests: () => requests,
    /** The step events and the lines printed, in one order. */
    sequence: () => inOneOrder(progress.events(), lines),
    run: (args: LinkArgs & { readonly output: "text" | "json" }) =>
      Effect.either(Effect.provide(runLink(args), layer)),
  };
};

const failed = <A, E>(answer: Either.Either<A, E>): E =>
  Either.getOrThrowWith(Either.flip(answer), () => new Error("it succeeded"));

effectTest(
  "no bunny.jsonc: --id makes bunny.jsonc with the script's id, name and type, and writes no .bunny/script.json",
  () =>
    Effect.gen(function* () {
      const w = world();
      yield* w.run({ output: "json", id: SEEDED.alpha });
      const made = w.configs.get(FILE);
      if (made?.text === undefined) {
        throw new Error("no bunny.jsonc was made");
      }
      expect(JSON.parse(made.text).scripts).toEqual({
        id: SEEDED.alpha,
        name: "alpha-standalone",
        type: "standalone",
      });
      expect(w.files.read(LINK)).toBeUndefined();
    }),
);

describe("link: one row per starting state", () => {
  interface Row {
    readonly name: string;
    readonly options?: WorldOptions;
    readonly args?: LinkArgs & { readonly output?: "text" | "json" };
    /** The document, or the failure's tag. */
    readonly answer: { readonly Id: number; readonly Name: string } | string;
    /** The working directory's file after, the link here after, the file above after. */
    readonly here: string | undefined;
    readonly link?: string;
    readonly above?: string;
    readonly requests: number;
    readonly sequence: ReadonlyArray<string>;
  }
  const ALPHA_DOC = { Id: 1001, Name: "alpha-standalone" };
  const rows: ReadonlyArray<Row> = [
    {
      name: "no bunny.jsonc here or above, no link: a file is made",
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "the same under JSON: no Linked to, the Wrote line alone",
      args: { output: "json" },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "a bunny.jsonc with no section and a known version: the section is appended",
      options: { configs: { [FILE]: { text: NO_SECTION } } },
      answer: ALPHA_DOC,
      here: ADDED_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote the scripts section of bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "the same, no version: refused before the login",
      options: { configs: { [FILE]: { text: "{}\n" } } },
      answer: "LinkRefused",
      here: "{}\n",
      requests: 0,
      sequence: [],
    },
    {
      name: "a blank bunny.jsonc: refused before the login",
      options: { configs: { [FILE]: { text: "// nothing\n" } } },
      answer: "LinkRefused",
      here: "// nothing\n",
      requests: 0,
      sequence: [],
    },
    {
      name: "a section with no id, name or type: all three are written",
      options: { configs: { [FILE]: { text: EMPTY_SECTION } } },
      answer: ALPHA_DOC,
      here: FILLED_EMPTY,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote the scripts section of bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "a section with a name and no id: the id and the type are written, the name is kept with a warning",
      options: { configs: { [FILE]: { text: NAMED } } },
      answer: ALPHA_DOC,
      here: FILLED_NAMED,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote the scripts section of bunny.jsonc (script 1001). Commit it.",
        'warn: bunny.jsonc keeps "name": "site"; script 1001 is named "alpha-standalone".',
      ],
    },
    {
      name: "a section whose id is the one typed: nothing is written, the script is still fetched",
      options: { configs: { [FILE]: { text: withId(SEEDED.alpha) } } },
      answer: ALPHA_DOC,
      here: withId(SEEDED.alpha),
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: bunny.jsonc already names script 1001; nothing was written.",
      ],
    },
    {
      name: "a section whose id is another: refused before the login",
      options: { configs: { [FILE]: { text: withId(SEEDED.gamma) } } },
      answer: "LinkRefused",
      here: withId(SEEDED.gamma),
      requests: 0,
      sequence: [],
    },
    {
      name: "a bunny.jsonc that does not parse, with --id: refused before the login",
      options: { configs: { [FILE]: { text: BROKEN } } },
      answer: "LinkRefused",
      here: BROKEN,
      requests: 0,
      sequence: [],
    },
    {
      name: "a read-only bunny.jsonc: refused before the login",
      options: {
        configs: { [FILE]: { text: NO_SECTION, unwritable: "EACCES" } },
      },
      answer: "LinkRefused",
      here: NO_SECTION,
      requests: 0,
      sequence: [],
    },
    {
      name: "a comment where the section would go: refused before the login",
      options: { configs: { [FILE]: { text: COMMENT_IN_THE_WAY } } },
      answer: "LinkRefused",
      here: COMMENT_IN_THE_WAY,
      requests: 0,
      sequence: [],
    },
    {
      name: "no bunny.jsonc and a directory that takes none: refused before the login",
      options: { uncreatable: () => "EACCES" },
      answer: "LinkRefused",
      here: undefined,
      requests: 0,
      sequence: [],
    },
    {
      name: "a bunny.jsonc above with a section naming another script, none here: a file here, the warning, the file above as it was",
      options: { configs: { [ABOVE]: { text: withId(SEEDED.gamma) } } },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      above: withId(SEEDED.gamma),
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        "warn: ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
      ],
    },
    {
      name: "a bunny.jsonc above naming the script typed, none here: the same, not already",
      options: { configs: { [ABOVE]: { text: withId(SEEDED.alpha) } } },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      above: withId(SEEDED.alpha),
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        "warn: ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
      ],
    },
    {
      name: "a bunny.jsonc above that does not parse, none here: a file here, the warning",
      options: { configs: { [ABOVE]: { text: BROKEN } } },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      above: BROKEN,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        "warn: ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
      ],
    },
    {
      name: "a link file here naming another script: it is removed, and the line says so",
      options: { link: LINKED_GAMMA },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001) and removed .bunny/script.json. Commit bunny.jsonc.",
      ],
    },
    {
      name: "a link file here naming only a type: removed",
      options: { link: '{"scriptType":2}' },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001) and removed .bunny/script.json. Commit bunny.jsonc.",
      ],
    },
    {
      name: "a link file here that is not JSON: removed",
      options: { link: "{ not json" },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001) and removed .bunny/script.json. Commit bunny.jsonc.",
      ],
    },
    {
      name: "a directory where the link file is: the file is written, the removal fails with a warning, exit 0",
      options: { plant: (files) => files.write(`${LINK}/keep`, "") },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        "warn: Could not remove .bunny/script.json (it is not a file). It is no longer read: remove it.",
      ],
    },
    {
      name: "a section with a link beside it that names the script: already, and the link is removed",
      options: {
        configs: { [FILE]: { text: withId(SEEDED.alpha) } },
        link: '{"id":1001}',
      },
      answer: ALPHA_DOC,
      here: withId(SEEDED.alpha),
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: bunny.jsonc already names script 1001; removed .bunny/script.json.",
      ],
    },
    {
      name: "a .bunny that is a symbolic link: nothing under it is read or removed",
      options: {
        plant: (files) => {
          files.write("/elsewhere/script.json", LINKED_GAMMA);
          files.link(`${ROOT}/.bunny`, "/elsewhere");
        },
      },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      link: LINKED_GAMMA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "a link in the directory above, none here: it is left, and a file is made here",
      options: { linkAbove: LINKED_GAMMA },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
      ],
    },
    {
      name: "a section with a type and no id: the id and the name are written, the type is kept with a warning",
      options: {
        configs: {
          [FILE]: { text: section('{\n    "type": "middleware"\n  }') },
        },
      },
      answer: ALPHA_DOC,
      here: `{\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "middleware"\n  }\n}\n`,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote the scripts section of bunny.jsonc (script 1001). Commit it.",
        'warn: bunny.jsonc keeps "type": "middleware"; script 1001 is of type "standalone".',
      ],
    },
    {
      name: "a script whose name bunny.jsonc cannot hold: the name is left out, with a warning that prints it escaped",
      options: { answered: (script) => ({ ...script, name: "alpha\u200b" }) },
      answer: { Id: 1001, Name: "alpha\u200b" },
      here: `{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "type": "standalone"\n  }\n}\n`,
      requests: 1,
      sequence: [
        ...FETCHED,
        "success: Linked to alpha\u200b (1001).",
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        'warn: The script\'s name ("alpha\\u{200b}") is not one bunny.jsonc can hold; scripts.name was left out.',
      ],
    },
    {
      name: "a section naming the script, and a link file here that cannot be removed: already, then the warning",
      options: {
        configs: { [FILE]: { text: withId(SEEDED.alpha) } },
        link: LINKED_GAMMA,
        refusals: { remove: "EPERM" },
      },
      answer: ALPHA_DOC,
      here: withId(SEEDED.alpha),
      link: LINKED_GAMMA,
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: bunny.jsonc already names script 1001; nothing was written.",
        "warn: Could not remove .bunny/script.json (EPERM). It is no longer read: remove it.",
      ],
    },
    {
      name: "a link file here that cannot be removed, and a bunny.jsonc above: the warnings in their order, the link's before the file above's",
      options: {
        configs: { [ABOVE]: { text: withId(SEEDED.gamma) } },
        link: LINKED_GAMMA,
        refusals: { remove: "EPERM" },
      },
      answer: ALPHA_DOC,
      here: MADE_ALPHA,
      link: LINKED_GAMMA,
      above: withId(SEEDED.gamma),
      requests: 1,
      sequence: [
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote bunny.jsonc (script 1001). Commit it.",
        "warn: Could not remove .bunny/script.json (EPERM). It is no longer read: remove it.",
        "warn: ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
      ],
    },
  ];
  for (const row of rows) {
    effectTest(row.name, () =>
      Effect.gen(function* () {
        const w = world(row.options);
        const answer = yield* w.run({
          id: SEEDED.alpha,
          output: "text",
          ...row.args,
        });
        if (typeof row.answer === "string") {
          expect<string>(failed(answer)._tag).toBe(row.answer);
        } else {
          const linked = Either.getOrThrow(answer);
          expect<unknown>({ Id: linked.id, Name: linked.name }).toEqual(
            row.answer,
          );
        }
        expect(w.configs.get(FILE)?.text).toBe(row.here);
        // The link file here: removed, unless the row says what stays. Behind a `.bunny` that is a link, what it leads to.
        const linkNow =
          row.options?.plant === undefined
            ? w.files.read(LINK)?.content
            : w.files.read("/elsewhere/script.json")?.content;
        if (row.link !== undefined) expect(linkNow).toBe(row.link);
        else if (typeof row.answer === "string") {
          expect(w.files.read(LINK)?.content).toBe(row.options?.link);
        } else if (row.options?.plant === undefined) {
          expect(linkNow).toBeUndefined();
        }
        expect(w.configs.get(ABOVE)?.text).toBe(row.above);
        expect(w.files.read(LINK_ABOVE)?.content).toBe(row.options?.linkAbove);
        expect(w.requests()).toBe(row.requests);
        expect(w.sequence()).toEqual(row.sequence);
      }),
    );
  }
});

describe("link through a bunny.jsonc that is a symbolic link, on the live services and a disk", () => {
  /** A project whose `bunny.jsonc` is a link to `../outside/bunny.jsonc`, which holds `text` when one is given and is not there otherwise. */
  const linked = (text?: string) =>
    Effect.map(temporaryDirectory("link-config-link"), (root) => {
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
    const w = world();
    return Effect.either(
      Effect.provide(
        runLink({ id: SEEDED.alpha, output: "json" }),
        Layer.mergeAll(
          w.layer,
          Layer.succeed(
            ProjectConfig,
            liveProjectConfig({ cwd: () => project }),
          ),
          Layer.succeed(
            ProjectDirectory,
            liveProjectDirectory(() => project),
          ),
        ),
      ),
    );
  };

  effectTest(
    "the target outside the project gains the section, and the name stays a link; the project's link file is removed and the one beside the target is untouched",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { project, outside, target } = yield* linked(APPS_ONLY);
          mkdirSync(join(project, ".bunny"));
          writeFileSync(join(project, ".bunny", "script.json"), LINKED_GAMMA);
          mkdirSync(join(outside, ".bunny"));
          writeFileSync(join(outside, ".bunny", "script.json"), LINKED_GAMMA);
          Either.getOrThrow(yield* onDisk(project));
          expect(readFileSync(target, "utf8")).toBe(
            APPS_ONLY.replace(
              '"name": "shop"\n  }\n}',
              '"name": "shop"\n  },\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}',
            ),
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
          ).toBe(LINKED_GAMMA);
        }),
      ),
  );

  effectTest(
    "a dangling link is refused with Could not read bunny.jsonc (ENOENT), and nothing is made at its target",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { project, target } = yield* linked();
          const failure = failed(yield* onDisk(project));
          expect(failure).toBeInstanceOf(LinkRefused);
          if (!(failure instanceof LinkRefused)) return;
          expect(linkErrors.LinkRefused(failure)).toEqual({
            message: "Could not read bunny.jsonc (ENOENT).",
            hint: "Fix it.",
          });
          expect(lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
          expect(lstatSync(join(project, "bunny.jsonc")).isSymbolicLink()).toBe(
            true,
          );
        }),
      ),
  );
});

/** The refusals, each with the world that gives it and its presentation, compared whole. */
const REFUSALS: ReadonlyArray<
  readonly [
    string,
    WorldOptions,
    LinkRefusedReason,
    { readonly message: string; readonly hint?: string },
  ]
> = [
  [
    "a section naming another script",
    { configs: { [FILE]: { text: withId(SEEDED.gamma) } } },
    {
      kind: "names-a-script",
      found: SEEDED.gamma,
      given: Option.some(SEEDED.alpha),
    },
    {
      message: "bunny.jsonc names script 1003 already (scripts.id).",
      hint: "To link script 1001 instead, change scripts.id in bunny.jsonc by hand.",
    },
  ],
  [
    "no section and no version",
    { configs: { [FILE]: { text: "{}\n" } } },
    { kind: "version", found: Option.none() },
    {
      message:
        "bunny.jsonc has no version this CLI can add a scripts section under (none).",
      hint: 'Set "version": "2026-05-11" in it.',
    },
  ],
  [
    "no section and a version that holds an escape and a reversal",
    {
      configs: {
        [FILE]: { text: '{ "version": "\\u001b[31mred\\u202e" }\n' },
      },
    },
    { kind: "version", found: Option.some("\u001b[31mred‮") },
    {
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("\\u001b[31mred\\u{202e}").',
      hint: 'Set "version": "2026-05-11" in it.',
    },
  ],
  [
    "no section and a version a newer CLI writes",
    { configs: { [FILE]: { text: '{ "version": "2999-01-01" }\n' } } },
    { kind: "version", found: Option.some("2999-01-01") },
    {
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("2999-01-01").',
      hint: "Update the CLI.",
    },
  ],
  [
    "no section and a version that is not text",
    { configs: { [FILE]: { text: '{ "version": 7 }\n' } } },
    { kind: "version", found: Option.some(7) },
    {
      message:
        "bunny.jsonc has no version this CLI can add a scripts section under (not text).",
      hint: 'Set "version": "2026-05-11" in it.',
    },
  ],
  [
    "a file nobody may read",
    { configs: { [FILE]: { unreadable: "EACCES" } } },
    { kind: "unusable", why: { kind: "unreadable", code: "EACCES" } },
    {
      message: "Could not read bunny.jsonc (EACCES).",
      hint: "Make bunny.jsonc readable.",
    },
  ],
  [
    "a directory named bunny.jsonc",
    { configs: { [FILE]: { unreadable: "EISDIR" } } },
    { kind: "unusable", why: { kind: "unreadable", code: "EISDIR" } },
    {
      message: "Could not read bunny.jsonc (EISDIR).",
      hint: "Remove bunny.jsonc.",
    },
  ],
  [
    "a dangling link",
    { configs: { [FILE]: { link: "nowhere" } } },
    { kind: "unusable", why: { kind: "unreadable", code: "ENOENT" } },
    { message: "Could not read bunny.jsonc (ENOENT).", hint: "Fix it." },
  ],
  [
    "a blank file",
    { configs: { [FILE]: { text: "  // nothing\n" } } },
    { kind: "unusable", why: { kind: "blank" } },
    { message: "bunny.jsonc holds no configuration.", hint: "Remove it." },
  ],
  [
    "a read-only file",
    { configs: { [FILE]: { text: NO_SECTION, unwritable: "EROFS" } } },
    { kind: "cannot-take", why: { kind: "unavailable", code: "EROFS" } },
    {
      message: "bunny.jsonc cannot take scripts.id (the file is read-only).",
      hint: "Make the file writable.",
    },
  ],
  [
    "a file the system refuses with another code",
    { configs: { [FILE]: { text: NO_SECTION, unwritable: "EIO" } } },
    { kind: "cannot-take", why: { kind: "unavailable", code: "EIO" } },
    {
      message: "bunny.jsonc cannot take scripts.id (EIO).",
      hint: "Make the file writable.",
    },
  ],
  [
    "a comment in the way",
    { configs: { [FILE]: { text: COMMENT_IN_THE_WAY } } },
    { kind: "cannot-take", why: { kind: "edit" } },
    {
      message:
        "bunny.jsonc cannot take scripts.id (a comment is where it would go).",
      hint: "Move the comment.",
    },
  ],
  [
    "a directory that takes no file",
    { uncreatable: () => "EACCES" },
    { kind: "cannot-create", code: "EACCES" },
    {
      message: "bunny.jsonc cannot be created in this directory (EACCES).",
      hint: "Make the directory writable.",
    },
  ],
  [
    "a directory that takes no file, for another reason",
    { uncreatable: () => "ENOTDIR" },
    { kind: "cannot-create", code: "ENOTDIR" },
    { message: "bunny.jsonc cannot be created in this directory (ENOTDIR)." },
  ],
];

describe("link refuses before the login", () => {
  effectTest(
    "each refusal, logged out: the refusal, no request, no file changed",
    () =>
      Effect.gen(function* () {
        for (const [, options, reason, presentation] of REFUSALS) {
          const w = world({ ...options, loggedIn: false, link: LINKED_GAMMA });
          const before = w.configs.get(FILE);
          const failure = failed(
            yield* w.run({ id: SEEDED.alpha, output: "json" }),
          );
          expect(failure).toEqual(
            new LinkRefused({ reason, config: Option.none() }),
          );
          expect(failure instanceof LinkRefused).toBe(true);
          if (failure instanceof LinkRefused) {
            expect(linkErrors.LinkRefused(failure)).toEqual(presentation);
          }
          expect(w.requests()).toBe(0);
          expect(w.configs.get(FILE)).toEqual(before);
          expect(w.files.read(LINK)?.content).toBe(LINKED_GAMMA);
        }
      }),
  );

  effectTest(
    "a file that does not parse, and a section that does not decode: the family's sentence, its issues, then Fix it",
    () =>
      Effect.gen(function* () {
        const broken = world({ configs: { [FILE]: { text: BROKEN } } });
        const failure = failed(
          yield* broken.run({ id: SEEDED.alpha, output: "json" }),
        );
        if (!(failure instanceof LinkRefused)) throw new Error("not refused");
        const shown = linkErrors.LinkRefused(failure);
        expect(shown.message).toBe("bunny.jsonc cannot be used (1 issue).");
        expect(shown.hint?.endsWith("\nFix it.")).toBe(true);
        const invalid = world({
          configs: { [FILE]: { text: section('{ "main": 7 }') } },
        });
        const refused = failed(
          yield* invalid.run({ id: SEEDED.alpha, output: "json" }),
        );
        if (!(refused instanceof LinkRefused)) throw new Error("not refused");
        expect(linkErrors.LinkRefused(refused).message).toBe(
          "bunny.jsonc is not a valid scripts configuration (1 issue).",
        );
      }),
  );

  effectTest(
    "each refusal's hint applied: the same world then links, and the refused file is unchanged but for the write",
    () =>
      Effect.gen(function* () {
        // Hints no test can apply: `Update the CLI.`, `Fix it.`, and a directory that takes no file for a reason with no hint.
        const applied: ReadonlyArray<
          readonly [
            string,
            WorldOptions,
            (configs: Map<string, MemoryConfigFile>) => void,
            string,
          ]
        > = [
          [
            "change scripts.id by hand",
            { configs: { [FILE]: { text: withId(SEEDED.gamma) } } },
            (configs) => configs.set(FILE, { text: withId(SEEDED.alpha) }),
            withId(SEEDED.alpha),
          ],
          [
            "set the version",
            { configs: { [FILE]: { text: "{}\n" } } },
            (configs) => configs.set(FILE, { text: NO_SECTION }),
            ADDED_ALPHA,
          ],
          [
            "make it readable",
            { configs: { [FILE]: { unreadable: "EACCES" } } },
            (configs) => configs.set(FILE, { text: NO_SECTION }),
            ADDED_ALPHA,
          ],
          [
            "remove the directory",
            { configs: { [FILE]: { unreadable: "EISDIR" } } },
            (configs) => configs.delete(FILE),
            MADE_ALPHA,
          ],
          [
            "remove the blank file",
            { configs: { [FILE]: { text: "// nothing\n" } } },
            (configs) => configs.delete(FILE),
            MADE_ALPHA,
          ],
          [
            "make the file writable",
            { configs: { [FILE]: { text: NO_SECTION, unwritable: "EROFS" } } },
            (configs) => configs.set(FILE, { text: NO_SECTION }),
            ADDED_ALPHA,
          ],
          [
            "move the comment",
            { configs: { [FILE]: { text: COMMENT_IN_THE_WAY } } },
            (configs) =>
              configs.set(FILE, { text: `{\n  // pinned\n  ${VERSION}\n}\n` }),
            `{\n  // pinned\n  ${VERSION},\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n`,
          ],
        ];
        for (const [, options, apply, after] of applied) {
          const w = world(options);
          expect(
            failed(yield* w.run({ id: SEEDED.alpha, output: "json" }))._tag,
          ).toBe("LinkRefused");
          apply(w.configs);
          expect(
            Either.isRight(yield* w.run({ id: SEEDED.alpha, output: "json" })),
          ).toBe(true);
          expect(w.configs.get(FILE)?.text).toBe(after);
        }
        // A directory made writable.
        const host = { code: "EACCES" as string | undefined };
        const directory = world({ uncreatable: () => host.code });
        expect(
          failed(yield* directory.run({ id: SEEDED.alpha, output: "json" }))
            ._tag,
        ).toBe("LinkRefused");
        host.code = undefined;
        yield* directory.run({ id: SEEDED.alpha, output: "json" });
        expect(directory.configs.get(FILE)?.text).toBe(MADE_ALPHA);
      }),
  );

  effectTest(
    "a section with an id and no --id: refused before the listing, at a terminal too",
    () =>
      Effect.gen(function* () {
        for (const output of ["text", "json"] as const) {
          const w = world({
            configs: { [FILE]: { text: withId(SEEDED.gamma) } },
          });
          const failure = failed(yield* w.run({ output }));
          expect(failure).toEqual(
            new LinkRefused({
              reason: {
                kind: "names-a-script",
                found: SEEDED.gamma,
                given: Option.none(),
              },
              config: Option.none(),
            }),
          );
          expect(w.requests()).toBe(0);
          expect(w.prompt.asked()).toEqual([]);
        }
      }),
  );

  effectTest(
    "--id 0 beside a section naming another script: the refusal, with the hint that names no id; with no section, InvalidScriptId after the login",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [FILE]: { text: withId(SEEDED.gamma) } },
        });
        const failure = failed(yield* w.run({ id: 0, output: "json" }));
        if (!(failure instanceof LinkRefused)) throw new Error("not refused");
        expect(linkErrors.LinkRefused(failure).hint).toBe(
          "Change scripts.id in bunny.jsonc by hand to link another script.",
        );
        const bare = world();
        expect(failed(yield* bare.run({ id: 0, output: "json" }))._tag).toBe(
          "InvalidScriptId",
        );
        const loggedOut = world({ loggedIn: false });
        expect(
          failed(yield* loggedOut.run({ id: 0, output: "json" }))._tag,
        ).toBe("NotLoggedIn");
        expect(bare.requests()).toBe(0);
        expect(bare.configs.size).toBe(0);
      }),
  );
});

describe("link: a write that did not happen, by reason", () => {
  interface ReasonRow {
    readonly name: string;
    readonly options: (flag: { set: boolean }) => WorldOptions;
    /** The warning, given the remedy's form for a run with the id typed. */
    readonly warning: string;
  }
  const again = "Run `bunny scripts link --id 1001` again.";
  const BY_REASON: {
    readonly [Kind in ExistingNotWrittenReason["kind"]]: ReadonlyArray<ReasonRow>;
  } = {
    other: [
      {
        name: "another command wrote a different scripts.id meanwhile",
        options: () => ({
          configs: { [FILE]: { text: EMPTY_SECTION } },
          whenFetched: (configs) =>
            configs.set(FILE, { text: withId(SEEDED.gamma) }),
        }),
        warning:
          "bunny.jsonc names script 1003 now (scripts.id), and was left as it is. To link script 1001 instead, change scripts.id in bunny.jsonc by hand.",
      },
    ],
    changed: [
      {
        name: "bunny.jsonc was edited meanwhile and no longer takes the keys",
        options: () => ({
          configs: { [FILE]: { text: NO_SECTION } },
          whenFetched: (configs) =>
            configs.set(FILE, { text: COMMENT_IN_THE_WAY }),
        }),
        warning: `bunny.jsonc changed during the link, and was left as it is. ${again}`,
      },
    ],
    appeared: [
      {
        name: "a bunny.jsonc appeared where one was to be made",
        options: () => ({
          whenFetched: (configs) => configs.set(FILE, { text: "{}\n" }),
        }),
        warning: `A bunny.jsonc appeared in this directory during the link, and was left as it is. ${again}`,
      },
    ],
    gone: [
      {
        name: "bunny.jsonc is gone",
        options: () => ({
          configs: { [FILE]: { text: NO_SECTION } },
          whenFetched: (configs) => configs.delete(FILE),
        }),
        warning: `bunny.jsonc is no longer there; nothing was written. ${again}`,
      },
      {
        name: "the directory is gone, with no hint",
        options: (flag) => ({
          uncreatable: () => (flag.set ? "ENOENT" : undefined),
          whenFetched: () => {
            flag.set = true;
          },
        }),
        warning: "This directory is no longer there; nothing was written.",
      },
    ],
    unavailable: [
      {
        name: "the system refused the rewrite",
        options: () => ({
          configs: { [FILE]: { text: NO_SECTION } },
          whenFetched: (configs) =>
            configs.set(FILE, { text: NO_SECTION, unwritable: "ENOSPC" }),
        }),
        warning:
          "Could not write bunny.jsonc (ENOSPC). Check the file, then run `bunny scripts link --id 1001` again.",
      },
      {
        name: "the system refused the new file's write",
        options: (flag) => ({
          uncreatable: () => (flag.set ? "ENOSPC" : undefined),
          whenFetched: () => {
            flag.set = true;
          },
        }),
        warning:
          "bunny.jsonc may be there, incomplete (ENOSPC). Remove it, then run `bunny scripts link --id 1001` again.",
      },
    ],
    "answered-another": [
      {
        name: "bunny.net answered another script than the one asked for, with no hint",
        options: () => ({
          answered: (script) => ({ ...script, id: SEEDED.beta }),
        }),
        warning:
          "bunny.net answered with script 1002 when asked for script 1001; bunny.jsonc was left as it is.",
      },
    ],
  };
  for (const [kind, rows] of Object.entries(BY_REASON)) {
    for (const row of rows) {
      for (const how of ["with --id typed", "after a pick"] as const) {
        // After a pick no id was judged, so bunny.net's answer is the script picked.
        if (how === "after a pick" && kind === "answered-another") continue;
        effectTest(`${row.name} (${kind}), ${how}`, () =>
          Effect.gen(function* () {
            const options = row.options({ set: false });
            const w = world({
              ...options,
              answers: (listed) =>
                listed.filter((script) => script.id === SEEDED.alpha),
            });
            const before = w.configs.get(FILE);
            const failure = failed(
              yield* w.run(
                how === "with --id typed"
                  ? { id: SEEDED.alpha, output: "text" }
                  : { output: "text" },
              ),
            );
            expect(failure._tag).toBe("LinkNotRecorded");
            if (failure._tag !== "LinkNotRecorded") return;
            expect(linkErrors.LinkNotRecorded(failure)).toEqual({
              message:
                "Script 1001 was not linked: it could not be recorded in bunny.jsonc.",
              hint: "Read the warning printed before this error (on stderr): it says why.",
            });
            expect(
              w.sequence().filter((line) => line.startsWith("warn: ")),
            ).toEqual([`warn: ${row.warning}`]);
            expect(w.sequence()).not.toContain(LINKED_ALPHA_LINE);
            // Nothing was written by this run: the file is as the other party left it.
            if (kind === "answered-another") {
              expect(w.configs.get(FILE)).toEqual(before);
            }
          }),
        );
      }
    }
  }
});

describe("link: what it says of a file above", () => {
  effectTest(
    "a bunny.jsonc above: the warning names it, relative, for each kind readAbove finds; the file above is unchanged",
    () =>
      Effect.gen(function* () {
        const kinds: ReadonlyArray<MemoryConfigFile> = [
          { text: withId(SEEDED.gamma) },
          { text: NO_SECTION },
          { text: BROKEN },
          { unreadable: "EACCES" },
          { unreadable: "EISDIR" },
          { link: "nowhere" },
        ];
        for (const above of kinds) {
          const w = world({ configs: { [ABOVE]: above } });
          Either.getOrThrow(yield* w.run({ id: SEEDED.alpha, output: "json" }));
          expect(w.sequence().at(-1)).toBe(
            "warn: ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
          );
          expect(w.configs.get(ABOVE)).toEqual(above);
          expect(w.configs.get(FILE)?.text).toBe(MADE_ALPHA);
        }
      }),
  );
});

describe("link: what it writes is read back", () => {
  const readBack = (w: ReturnType<typeof world>) =>
    Effect.provide(selectScript({ output: "json" }), w.layer);
  effectTest(
    "what link writes is read as that script: one get and no picker",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [string, WorldOptions, number, string]
        > = [
          ["a standalone script, a new file", {}, SEEDED.alpha, MADE_ALPHA],
          ["a middleware script, a new file", {}, SEEDED.beta, MADE_BETA],
          [
            "after already",
            { configs: { [FILE]: { text: withId(SEEDED.alpha) } } },
            SEEDED.alpha,
            withId(SEEDED.alpha),
          ],
          [
            "after a section filled beside an app block",
            { configs: { [FILE]: { text: APPS_ONLY } } },
            SEEDED.beta,
            APPS_WITH_BETA,
          ],
        ];
        for (const [, options, id, text] of rows) {
          const w = world(options);
          Either.getOrThrow(yield* w.run({ id, output: "json" }));
          expect(w.configs.get(FILE)?.text).toBe(text);
          const requests = w.requests();
          const selected = yield* readBack(w);
          expect<number>(selected.script.id).toBe(id);
          expect(selected.picked).toEqual(Option.none());
          expect(w.requests() - requests).toBe(1);
          expect(w.prompt.asked()).toEqual([]);
        }
      }),
  );
});

describe("link: a DNS script", () => {
  effectTest(
    "a DNS script: refused after the fetch, nothing written, the link here still there",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<readonly [string, WorldOptions]> = [
          ["no file", {}],
          [
            "a section with no id",
            { configs: { [FILE]: { text: EMPTY_SECTION } } },
          ],
          [
            "a section naming it",
            { configs: { [FILE]: { text: withId(SEEDED.delta) } } },
          ],
          ["a link file here", { link: LINKED_GAMMA }],
        ];
        for (const [, options] of rows) {
          for (const output of ["text", "json"] as const) {
            const w = world(options);
            const before = w.configs.get(FILE);
            const failure = failed(yield* w.run({ id: SEEDED.delta, output }));
            expect(failure._tag).toBe("DnsScriptNotLinked");
            if (failure._tag !== "DnsScriptNotLinked") return;
            expect(linkErrors.DnsScriptNotLinked(failure)).toEqual({
              message:
                "Script 1004 is a DNS script, which bunny.jsonc does not record.",
              hint: "Give its id to each `bunny scripts` command you run; `bunny dns scripts link 1004` links it for `bunny dns scripts` only.",
            });
            expect(w.requests()).toBe(1);
            expect(w.configs.get(FILE)).toEqual(before);
            expect(w.files.read(LINK)?.content).toBe(options.link);
            expect(w.sequence()).toEqual(FETCHED);
          }
        }
      }),
  );

  effectTest(
    "an account with only DNS scripts: the picker lists none, No Edge Scripts found in your account.",
    () =>
      Effect.gen(function* () {
        const account = seededAccount();
        const w = world({
          account: {
            ...account,
            scripts: account.scripts.filter(
              (script) => script.id === SEEDED.delta,
            ),
          },
        });
        const failure = failed(yield* w.run({ output: "text" }));
        expect(failure._tag).toBe("NoScriptsToLink");
        expect(w.prompt.asked()).toEqual([]);
        expect(w.configs.size).toBe(0);
      }),
  );
});

describe("link, for a run given its file", () => {
  /** A path that a shell would split: its remedies quote it. */
  const SHOWN = "apps/my api/x.jsonc";

  effectTest(
    "bound, through runLink: a write that loses its race says so with --config, and the failure names the file given",
    () =>
      Effect.gen(function* () {
        const named = `${ROOT}/${SHOWN}`;
        const w = world({
          config: named,
          configs: { [named]: { text: APPS_ONLY } },
          // Changed between the judgement and the write: the edit no longer takes the id.
          whenFetched: (configs) => {
            configs.set(named, { text: "{ not json" });
          },
        });
        const failure = failed(
          yield* w.run({ id: SEEDED.alpha, output: "text" }),
        );
        expect(w.sequence()).toContain(
          `warn: ${SHOWN} changed during the link, and was left as it is. Run \`bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'\` again.`,
        );
        expect(
          failure instanceof LinkNotRecorded &&
            linkErrors.LinkNotRecorded(failure).message,
        ).toBe(
          `Script 1001 was not linked: it could not be recorded in ${SHOWN}.`,
        );
      }),
  );

  effectTest(
    "bound, through runLink: a DNS script is refused naming the file given",
    () =>
      Effect.gen(function* () {
        const named = `${ROOT}/${SHOWN}`;
        const w = world({
          config: named,
          configs: { [named]: { text: APPS_ONLY } },
        });
        const failure = failed(
          yield* w.run({ id: SEEDED.delta, output: "json" }),
        );
        expect(
          failure instanceof DnsScriptNotLinked &&
            linkErrors.DnsScriptNotLinked(failure).message,
        ).toBe(`Script 1004 is a DNS script, which ${SHOWN} does not record.`);
      }),
  );
  const GIVEN = Option.some(SHOWN);
  const AGAIN =
    "Run `bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'` again.";
  const notWritten = (
    reason: ExistingNotWrittenReason,
    row: "new-file" | "add-section" = "add-section",
  ) =>
    ({
      kind: "not-written",
      path: `${ROOT}/${SHOWN}`,
      reason,
      row,
    }) as const;
  const reasons: ReadonlyArray<readonly [LinkRefusedReason, unknown]> = [
    [
      {
        kind: "names-a-script",
        found: SEEDED.gamma,
        given: Option.some(SEEDED.alpha),
      },
      {
        message: `${SHOWN} names script 1003 already (scripts.id).`,
        hint: `To link script 1001 instead, change scripts.id in ${SHOWN} by hand.`,
      },
    ],
    [
      { kind: "unusable", why: { kind: "unreadable", code: "EACCES" } },
      {
        message: `Could not read ${SHOWN} (EACCES).`,
        hint: `Make ${SHOWN} readable.`,
      },
    ],
    [
      { kind: "unusable", why: { kind: "unreadable", code: "EISDIR" } },
      {
        message: `${SHOWN} is a directory, not a configuration file.`,
        hint: "Pass the path of a file to --config.",
      },
    ],
    [
      { kind: "cannot-take", why: { kind: "edit" } },
      {
        message: `${SHOWN} cannot take scripts.id (a comment is where it would go).`,
        hint: "Move the comment.",
      },
    ],
    [
      { kind: "cannot-create", code: "ENOENT" },
      {
        message: `${SHOWN} cannot be created (ENOENT).`,
        hint: "Make the directory apps/my api first: no directory is made for --config.",
      },
    ],
    [
      { kind: "cannot-create", code: "EACCES" },
      {
        message: `${SHOWN} cannot be created (EACCES).`,
        hint: "Make apps/my api writable.",
      },
    ],
    [
      { kind: "cannot-create", code: "EIO" },
      { message: `${SHOWN} cannot be created (EIO).` },
    ],
  ];

  effectTest(
    "bound: every refusal and not-recorded reason names the path, the remedy carries --config shell-quoted, and the offer opens with The script was not linked",
    () =>
      Effect.gen(function* () {
        for (const [reason, presentation] of reasons) {
          expect<unknown>(
            linkErrors.LinkRefused(new LinkRefused({ reason, config: GIVEN })),
          ).toEqual(presentation);
          expect(
            offerRefusedLine(reason, GIVEN).startsWith(
              "The script was not linked. ",
            ),
          ).toBe(true);
        }
        const lines: ReadonlyArray<
          readonly [
            ExistingNotWrittenReason,
            "new-file" | "add-section",
            string,
          ]
        > = [
          [
            { kind: "other", found: SEEDED.gamma },
            "add-section",
            `${SHOWN} names script 1003 now (scripts.id), and was left as it is. To link script 1001 instead, change scripts.id in ${SHOWN} by hand.`,
          ],
          [
            { kind: "changed" },
            "add-section",
            `${SHOWN} changed during the link, and was left as it is. ${AGAIN}`,
          ],
          [
            { kind: "appeared" },
            "new-file",
            `${SHOWN} appeared during the link, and was left as it is. ${AGAIN}`,
          ],
          [
            { kind: "gone" },
            "new-file",
            "apps/my api is no longer there; nothing was written.",
          ],
          [
            { kind: "gone" },
            "add-section",
            `${SHOWN} is no longer there; nothing was written. ${AGAIN}`,
          ],
          [
            { kind: "unavailable", code: "ENOSPC" },
            "new-file",
            `${SHOWN} may be there, incomplete (ENOSPC). Remove it, then run \`bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'\` again.`,
          ],
          [
            { kind: "unavailable", code: "EIO" },
            "add-section",
            `Could not write ${SHOWN} (EIO). Check the file, then run \`bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'\` again.`,
          ],
          [
            { kind: "answered-another", answered: SEEDED.beta },
            "add-section",
            `bunny.net answered with script 1002 when asked for script 1001; ${SHOWN} was left as it is.`,
          ],
        ];
        for (const [reason, row, line] of lines) {
          expect(
            notRecordedLine(
              notWritten(reason, row),
              SEEDED.alpha,
              "link",
              GIVEN,
            ),
          ).toBe(line);
        }
        expect(
          notRecordedLine(
            notWritten({ kind: "changed" }),
            SEEDED.alpha,
            "offer",
            GIVEN,
          ),
        ).toBe(
          `${SHOWN} changed during the link, and was left as it is. Run \`bunny scripts link --id 1001 --config 'apps/my api/x.jsonc'\` to link it.`,
        );
        // A gone file in the working directory itself: the directory is gone.
        expect(
          notRecordedLine(
            {
              ...notWritten({ kind: "gone" }, "new-file"),
              path: `${ROOT}/x.jsonc`,
            },
            SEEDED.alpha,
            "link",
            Option.some("x.jsonc"),
          ),
        ).toBe("This directory is no longer there; nothing was written.");
        expect(
          linkErrors.LinkNotRecorded(
            new LinkNotRecorded({ id: SEEDED.alpha, config: GIVEN }),
          ).message,
        ).toBe(
          `Script 1001 was not linked: it could not be recorded in ${SHOWN}.`,
        );
        expect(dnsNotLinkedLine(SEEDED.delta, GIVEN)).toBe(
          `The script was not linked. Script 1004 is a DNS script, which ${SHOWN} does not record. Give its id to each \`bunny scripts\` command you run; \`bunny dns scripts link 1004\` links it for \`bunny dns scripts\` only.`,
        );
        expect(
          linkErrors.DnsScriptNotLinked(
            new DnsScriptNotLinked({ id: SEEDED.delta, config: GIVEN }),
          ).message,
        ).toBe(`Script 1004 is a DNS script, which ${SHOWN} does not record.`);
        expect(
          offerQuestion(true, SEEDED.alpha, "alpha-standalone", GIVEN),
        ).toBe(`Write scripts.id 1001 ("alpha-standalone") to ${SHOWN}?`);
        expect(
          offerQuestion(false, SEEDED.alpha, "alpha-standalone", GIVEN),
        ).toBe(`Create ${SHOWN} with scripts.id 1001 ("alpha-standalone")?`);
        // Through the command: another id in the named file is refused before the login, naming it.
        const w = world({
          config: `${ROOT}/${SHOWN}`,
          configs: { [`${ROOT}/${SHOWN}`]: { text: withId(SEEDED.gamma) } },
          loggedIn: false,
        });
        const failure = failed(
          yield* w.run({ id: SEEDED.alpha, output: "json" }),
        );
        expect(failure).toEqual(
          new LinkRefused({
            reason: {
              kind: "names-a-script",
              found: SEEDED.gamma,
              given: Option.some(SEEDED.alpha),
            },
            config: GIVEN,
          }),
        );
        expect(w.requests()).toBe(0);
      }),
  );

  effectTest(
    "bound to bunny.jsonc in the working directory: every line byte for byte as unbound",
    () =>
      Effect.gen(function* () {
        const starts: ReadonlyArray<Record<string, MemoryConfigFile>> = [
          {},
          { [FILE]: { text: APPS_ONLY } },
          { [FILE]: { text: withId(SEEDED.gamma) } },
        ];
        for (const configs of starts) {
          const unbound = world({ configs });
          const bound = world({ configs, config: FILE });
          const first = yield* unbound.run({
            id: SEEDED.alpha,
            output: "text",
          });
          const second = yield* bound.run({ id: SEEDED.alpha, output: "text" });
          expect(bound.sequence()).toEqual(unbound.sequence());
          expect(Either.isRight(second)).toBe(Either.isRight(first));
          if (Either.isLeft(first) && Either.isLeft(second)) {
            const left = first.left;
            const right = second.left;
            if (left instanceof LinkRefused && right instanceof LinkRefused) {
              expect(linkErrors.LinkRefused(right)).toEqual(
                linkErrors.LinkRefused(left),
              );
            }
          }
          expect(bound.configs.get(FILE)).toEqual(unbound.configs.get(FILE));
        }
      }),
  );

  effectTest("bound, another name: the new-file texts name the file", () =>
    Effect.gen(function* () {
      const NAMED_FILE = `${ROOT}/scripts.jsonc`;
      const w = world({
        config: NAMED_FILE,
        configs: { [FILE]: { text: APPS_ONLY } },
      });
      yield* w.run({ id: SEEDED.alpha, output: "text" });
      expect(w.sequence()).toEqual([
        ...FETCHED,
        LINKED_ALPHA_LINE,
        "success: Wrote scripts.jsonc (script 1001). Commit it.",
      ]);
      expect(w.configs.get(NAMED_FILE)?.text).toBe(MADE_ALPHA);
      expect(w.configs.get(FILE)?.text).toBe(APPS_ONLY);
      const refused = world({
        config: NAMED_FILE,
        uncreatable: () => "EACCES",
      });
      const failure = failed(
        yield* refused.run({ id: SEEDED.alpha, output: "json" }),
      );
      expect(
        failure instanceof LinkRefused && linkErrors.LinkRefused(failure),
      ).toEqual({
        message: "scripts.jsonc cannot be created (EACCES).",
        hint: "Make this directory writable.",
      });
    }),
  );

  effectTest(
    "bound: a path with a zero-width character, through each family of sentences, compared whole",
    () =>
      Effect.gen(function* () {
        yield* Effect.void;
        const hidden = Option.some("a\u200bpi/x.jsonc");
        const printed = '"a\\u{200b}pi/x.jsonc"';
        expect(
          linkErrors.LinkRefused(
            new LinkRefused({
              reason: { kind: "cannot-take", why: { kind: "edit" } },
              config: hidden,
            }),
          ),
        ).toEqual({
          message: `${printed} cannot take scripts.id (a comment is where it would go).`,
          hint: "Move the comment.",
        });
        expect(
          linkErrors.LinkRefused(
            new LinkRefused({
              reason: { kind: "cannot-create", code: "ENOENT" },
              config: hidden,
            }),
          ),
        ).toEqual({
          message: `${printed} cannot be created (ENOENT).`,
          hint: 'Make the directory "a\\u{200b}pi" first: no directory is made for --config.',
        });
        expect(
          notRecordedLine(
            {
              kind: "not-written",
              path: "/x",
              reason: { kind: "changed" },
              row: "add-section",
            },
            SEEDED.alpha,
            "link",
            hidden,
          ),
        ).toBe(
          `${printed} changed during the link, and was left as it is. Run \`bunny scripts link --id 1001 --config '${printed}'\` again.`,
        );
        expect(
          offerQuestion(true, SEEDED.alpha, "alpha-standalone", hidden),
        ).toBe(`Write scripts.id 1001 ("alpha-standalone") to ${printed}?`);
        expect(dnsNotLinkedLine(SEEDED.delta, hidden)).toContain(
          `which ${printed} does not record.`,
        );
      }),
  );
});

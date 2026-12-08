import { expect } from "bun:test";
import {
  ProjectConfig,
  ProjectDirectory,
  type ProjectDirectoryService,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { ScriptId, type ScriptSummary } from "../../script/domain/script.ts";
import {
  linkedScript,
  linkFileText,
  linksCounted,
  nearestLinkFile,
  pulledEnvRoot,
} from "./project-link.ts";

const ALPHA: ScriptSummary = {
  id: ScriptId.make(1001),
  name: "alpha-standalone",
  kind: "standalone",
};
const LINK =
  '{\n  "id": 1001,\n  "name": "alpha-standalone",\n  "scriptType": 1\n}\n';

/** The link readers over `files`, the run not given a configuration file. */
const within =
  (files: MemoryFiles) =>
  <A, E>(effect: Effect.Effect<A, E, ProjectConfig | ProjectDirectory>) =>
    effect.pipe(
      Effect.provideService(ProjectDirectory, memoryProjectDirectory(files)),
      Effect.provideService(
        ProjectConfig,
        memoryProjectConfig(new Map(), files.cwd),
      ),
    );

const dies =
  (name: string) =>
  (..._given: ReadonlyArray<unknown>): Effect.Effect<never> =>
    Effect.dieMessage(`ProjectDirectory.${name} was called`);

/** A `ProjectDirectory` on which any call is a defect: what is read through it would fail the test. */
const dyingDirectory: ProjectDirectoryService = {
  locate: dies("locate"),
  pathOf: () => {
    throw new Error("ProjectDirectory.pathOf was called");
  },
  read: dies("read"),
  write: dies("write"),
  readPlain: dies("readPlain"),
  remove: dies("remove"),
};

/** The run given `/work/project/apps/api/scripts.jsonc`, over a `ProjectDirectory` that dies on any call. */
const bound = <A, E>(
  effect: Effect.Effect<A, E, ProjectConfig | ProjectDirectory>,
) =>
  effect.pipe(
    Effect.provideService(ProjectDirectory, dyingDirectory),
    Effect.provideService(
      ProjectConfig,
      memoryProjectConfig(new Map(), {
        cwd: "/work/project",
        config: "/work/project/apps/api/scripts.jsonc",
      }),
    ),
  );

effectTest("without an id, the script the directory is linked to", () =>
  Effect.gen(function* () {
    const files = new MemoryFiles("/work/project");
    files.write("/work/project/.bunny/script.json", LINK);
    expect(yield* within(files)(linkedScript)).toEqual(Option.some(ALPHA.id));
  }),
);

effectTest("the link of a directory above counts", () =>
  Effect.gen(function* () {
    const files = new MemoryFiles("/work/project/src/deep");
    files.write("/work/project/.bunny/script.json", LINK);
    expect(Option.getOrNull(yield* within(files)(linkedScript))).toBe(ALPHA.id);
  }),
);

effectTest("without a link, none: which failure that is, is the caller's", () =>
  Effect.gen(function* () {
    expect(
      yield* within(new MemoryFiles("/work/project"))(linkedScript),
    ).toEqual(Option.none());
  }),
);

effectTest("a link file that cannot be read as one is no link", () =>
  Effect.gen(function* () {
    const files = new MemoryFiles("/work/project");
    files.write("/work/project/.bunny/script.json", "{ not json");
    expect(Option.isNone(yield* within(files)(linkedScript))).toBe(true);
  }),
);

effectTest(
  "the nearest link file with its path: here, above, and where it would be when there is none",
  () =>
    Effect.gen(function* () {
      const here = new MemoryFiles("/work/project");
      here.write("/work/project/.bunny/script.json", LINK);
      here.write("/work/.bunny/script.json", '{"id":5}');
      expect(yield* within(here)(nearestLinkFile)).toEqual(
        Option.some({
          root: "/work/project",
          path: "/work/project/.bunny/script.json",
          text: Option.some(LINK),
        }),
      );
      const above = new MemoryFiles("/work/project/src");
      above.write("/work/.bunny/script.json", '{"id":5}');
      expect(yield* within(above)(nearestLinkFile)).toEqual(
        Option.some({
          root: "/work",
          path: "/work/.bunny/script.json",
          text: Option.some('{"id":5}'),
        }),
      );
      expect(yield* within(above)(linkFileText)).toEqual(
        Option.some('{"id":5}'),
      );
      expect(
        yield* within(new MemoryFiles("/work/project"))(nearestLinkFile),
      ).toEqual(
        Option.some({
          root: "/work/project",
          path: "/work/project/.bunny/script.json",
          text: Option.none(),
        }),
      );
    }),
);

effectTest(
  "a nearest link file that cannot be read is a failure with its path",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write("/work/project/.bunny/script.json/inside", "");
      const exit = yield* Effect.either(within(files)(nearestLinkFile));
      expect(exit).toMatchObject({
        _tag: "Left",
        left: {
          _tag: "ProjectFileUnavailable",
          path: "/work/project/.bunny/script.json",
          code: "EISDIR",
        },
      });
    }),
);

effectTest(
  "bound: linkedScript and nearestLinkFile answer no link and read nothing",
  () =>
    Effect.gen(function* () {
      expect(yield* bound(linksCounted)).toBe(false);
      expect(yield* bound(linkedScript)).toEqual(Option.none());
      expect(yield* bound(nearestLinkFile)).toEqual(Option.none());
      expect(yield* bound(linkFileText)).toEqual(Option.none());
    }),
);

effectTest(
  "unbound, links count; the root a pull writes in is the nearest link's, and bound it is the named file's directory, with nothing searched",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project/src");
      files.write("/work/project/.bunny/script.json", LINK);
      expect(yield* within(files)(linksCounted)).toBe(true);
      expect(yield* within(files)(pulledEnvRoot)).toBe("/work/project");
      expect(yield* bound(pulledEnvRoot)).toBe("/work/project/apps/api");
    }),
);

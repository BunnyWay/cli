import { expect } from "bun:test";
import { ProjectDirectory } from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { ScriptId, type ScriptSummary } from "../../script/domain/script.ts";
import { linkedScript, linkFileText, nearestLinkFile } from "./project-link.ts";

const ALPHA: ScriptSummary = {
  id: ScriptId.make(1001),
  name: "alpha-standalone",
  kind: "standalone",
};
const LINK =
  '{\n  "id": 1001,\n  "name": "alpha-standalone",\n  "scriptType": 1\n}\n';

const within =
  (files: MemoryFiles) =>
  <A, E>(effect: Effect.Effect<A, E, ProjectDirectory>) =>
    Effect.provideService(
      effect,
      ProjectDirectory,
      memoryProjectDirectory(files),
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
      expect(yield* within(here)(nearestLinkFile)).toEqual({
        root: "/work/project",
        path: "/work/project/.bunny/script.json",
        text: Option.some(LINK),
      });
      const above = new MemoryFiles("/work/project/src");
      above.write("/work/.bunny/script.json", '{"id":5}');
      expect(yield* within(above)(nearestLinkFile)).toEqual({
        root: "/work",
        path: "/work/.bunny/script.json",
        text: Option.some('{"id":5}'),
      });
      expect(yield* within(above)(linkFileText)).toEqual(
        Option.some('{"id":5}'),
      );
      expect(
        yield* within(new MemoryFiles("/work/project"))(nearestLinkFile),
      ).toEqual({
        root: "/work/project",
        path: "/work/project/.bunny/script.json",
        text: Option.none(),
      });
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

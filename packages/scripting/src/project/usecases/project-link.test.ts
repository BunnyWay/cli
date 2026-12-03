import { expect } from "bun:test";
import { ProjectDirectory } from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { ScriptId, type ScriptSummary } from "../../script/domain/script.ts";
import { linkDirectory, linkedScript, resolveScript } from "./project-link.ts";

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

effectTest(
  "an id that was given is the script meant, whatever the directory is linked to",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write("/work/project/.bunny/script.json", LINK);
      const given = ScriptId.make(7);
      expect(yield* within(files)(resolveScript(Option.some(given)))).toBe(
        given,
      );
    }),
);

effectTest("without an id, the script the directory is linked to", () =>
  Effect.gen(function* () {
    const files = new MemoryFiles("/work/project");
    files.write("/work/project/.bunny/script.json", LINK);
    expect(yield* within(files)(resolveScript(Option.none()))).toBe(ALPHA.id);
  }),
);

effectTest("the link of a directory above counts", () =>
  Effect.gen(function* () {
    const files = new MemoryFiles("/work/project/src/deep");
    files.write("/work/project/.bunny/script.json", LINK);
    expect(Option.getOrNull(yield* within(files)(linkedScript))).toBe(ALPHA.id);
  }),
);

effectTest("without an id or a link, NoLinkedScript", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(
      within(new MemoryFiles("/work/project"))(resolveScript(Option.none())),
    );
    expect(failure._tag).toBe("NoLinkedScript");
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
  "linking writes the link file in the working directory, readable by its owner only",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      yield* within(files)(linkDirectory(ALPHA));
      expect(files.read("/work/project/.bunny/script.json")).toEqual({
        content: LINK,
        mode: 0o600,
      });
      expect(Option.getOrNull(yield* within(files)(linkedScript))).toBe(
        ALPHA.id,
      );
    }),
);

effectTest(
  "linking from below a linked project replaces that project's link",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project/src");
      files.write("/work/project/.bunny/script.json", '{"id":5}');
      yield* within(files)(linkDirectory(ALPHA));
      expect(files.read("/work/project/.bunny/script.json")?.content).toBe(
        LINK,
      );
      expect(
        files.read("/work/project/src/.bunny/script.json"),
      ).toBeUndefined();
    }),
);

effectTest(
  "linking through a state directory that leaves the project is refused, and nothing is written",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.link("/work/project/.bunny", "/elsewhere");
      const failure = yield* Effect.flip(within(files)(linkDirectory(ALPHA)));
      expect(failure._tag).toBe("UnsafeProjectPath");
      expect(files.read("/elsewhere/script.json")).toBeUndefined();
    }),
);

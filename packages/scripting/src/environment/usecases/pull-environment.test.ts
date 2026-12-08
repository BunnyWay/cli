import { expect } from "bun:test";
import { ProjectConfig, ProjectDirectory } from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
} from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { type ScriptVariable, VariableId } from "../../script/domain/script.ts";
import { pullEnvironment, pulledEnvFile } from "./pull-environment.ts";

const PATH = "/work/project/.bunny/.env";

const greeting: ScriptVariable = {
  id: VariableId.make(1),
  name: "GREETING",
  defaultValue: Option.some("hello"),
  required: false,
};

/** A pull over `files`; `config`, when given, is the file the run was given, absolute. */
const within =
  (files: MemoryFiles, config?: string) =>
  <A, E>(effect: Effect.Effect<A, E, ProjectConfig | ProjectDirectory>) =>
    effect.pipe(
      Effect.provideService(ProjectDirectory, memoryProjectDirectory(files)),
      Effect.provideService(
        ProjectConfig,
        memoryProjectConfig(new Map(), { cwd: files.cwd, config }),
      ),
    );

effectTest(
  "a pull writes the variables beside the link, for the owner only, and says where",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      expect(yield* within(files)(pulledEnvFile)).toEqual({
        path: PATH,
        exists: false,
      });
      expect(yield* within(files)(pullEnvironment([greeting]))).toEqual(
        Option.some(PATH),
      );
      expect(files.read(PATH)).toEqual({
        content: "GREETING=hello\n",
        mode: 0o600,
      });
      expect((yield* within(files)(pulledEnvFile)).exists).toBe(true);
    }),
);

effectTest(
  "a pull of no variables writes nothing and leaves a file already there as it is",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write(PATH, "KEPT=by-hand\n", 0o644);
      expect(yield* within(files)(pullEnvironment([]))).toEqual(Option.none());
      expect(files.read(PATH)).toEqual({
        content: "KEPT=by-hand\n",
        mode: 0o644,
      });
      const empty = new MemoryFiles("/work/project");
      yield* within(empty)(pullEnvironment([]));
      expect(empty.read(PATH)).toBeUndefined();
    }),
);

effectTest(
  "a directory where the pulled file should be counts as a file that is there, and a pull into it fails with the system's code",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project");
      files.write(`${PATH}/inside`, "");
      expect(yield* within(files)(pulledEnvFile)).toEqual({
        path: PATH,
        exists: true,
      });
      expect(
        yield* Effect.flip(within(files)(pullEnvironment([greeting]))),
      ).toMatchObject({
        _tag: "ProjectFileUnavailable",
        operation: "write",
        path: PATH,
        code: "EISDIR",
      });
    }),
);

effectTest(
  "bound: .env is written in the named file's directory, whatever its name; unbound, beside the nearest link",
  () =>
    Effect.gen(function* () {
      const files = new MemoryFiles("/work/project/apps/web");
      files.write("/work/project/.bunny/script.json", '{"id":1001}');
      const named = "/work/project/apps/api/staging.jsonc";
      const pulled = "/work/project/apps/api/.bunny/.env";
      expect(yield* within(files, named)(pulledEnvFile)).toEqual({
        path: pulled,
        exists: false,
      });
      expect(yield* within(files, named)(pullEnvironment([greeting]))).toEqual(
        Option.some(pulled),
      );
      expect(files.read(pulled)?.content).toBe("GREETING=hello\n");
      expect(files.read(PATH)).toBeUndefined();
      expect(yield* within(files)(pullEnvironment([greeting]))).toEqual(
        Option.some(PATH),
      );
    }),
);

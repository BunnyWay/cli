import { expect } from "bun:test";
import { ProjectDirectory } from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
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

const within =
  (files: MemoryFiles) =>
  <A, E>(effect: Effect.Effect<A, E, ProjectDirectory>) =>
    Effect.provideService(
      effect,
      ProjectDirectory,
      memoryProjectDirectory(files),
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

import { describe, expect, test } from "bun:test";
import { Effect, Either, Option } from "effect";
import { runEffect } from "./effect-test.ts";
import {
  type MemoryConfigFile,
  memoryProjectConfig,
} from "./project-config.ts";

/**
 * What the in-memory `ProjectConfig` can be made to do beyond the port's
 * contract: a file that takes some writes and then refuses, which is how
 * a test fails the second of two rewrites.
 */

const PATH = "/work/bunny.jsonc";
const append = (more: string) => (text: string) => Either.right(text + more);

const world = (file: MemoryConfigFile) => {
  const files = new Map<string, MemoryConfigFile>([[PATH, file]]);
  const config = memoryProjectConfig(files);
  const read = Effect.map(config.read(), Option.getOrThrow);
  return { files, config, read };
};

describe("a file that takes some writes and then no more", () => {
  test("one write left: found writable, the first rewrite is written, the second is refused with the code and writes nothing", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "a",
          unwritableAfter: { writes: 1, code: "EIO" },
        });
        const file = yield* w.read;
        yield* w.config.writable(file);
        expect(yield* w.config.rewrite(file, append("b"))).toEqual(
          Option.none(),
        );
        expect(w.files.get(PATH)?.text).toBe("ab");
        expect(
          yield* Effect.flip(w.config.rewrite(file, append("c"))),
        ).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: PATH,
          operation: "write",
          code: "EIO",
        });
        expect(yield* Effect.flip(w.config.writable(file))).toMatchObject({
          code: "EIO",
        });
        expect(w.files.get(PATH)?.text).toBe("ab");
      }),
    ));

  test("a rewrite whose change is refused writes nothing and is not counted", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "a",
          unwritableAfter: { writes: 1, code: "EIO" },
        });
        const file = yield* w.read;
        expect(
          yield* w.config.rewrite(file, () => Either.left("refused")),
        ).toEqual(Option.some("refused"));
        expect(yield* w.config.rewrite(file, append("b"))).toEqual(
          Option.none(),
        );
        expect(w.files.get(PATH)?.text).toBe("ab");
      }),
    ));

  test("no write left: refused from the start, as a file that is not to be written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({
          text: "a",
          unwritableAfter: { writes: 0, code: "EROFS" },
        });
        const file = yield* w.read;
        expect(yield* Effect.flip(w.config.writable(file))).toMatchObject({
          code: "EROFS",
        });
      }),
    ));

  test("control: without it, every rewrite is written", () =>
    runEffect(
      Effect.gen(function* () {
        const w = world({ text: "a" });
        const file = yield* w.read;
        yield* w.config.rewrite(file, append("b"));
        yield* w.config.rewrite(file, append("c"));
        expect(w.files.get(PATH)?.text).toBe("abc");
      }),
    ));
});

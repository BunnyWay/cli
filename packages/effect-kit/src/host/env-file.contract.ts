import { expect } from "bun:test";
import { Effect, Option } from "effect";
import { defineContract } from "../testing/contract.ts";
import type { EnvEntry, EnvFileService } from "./env-file.ts";

/**
 * What an `EnvFile` contract case is handed. The service's working directory
 * is `nested`, below `root`; no `.env` exists in either or above at the start.
 */
export interface EnvFileSubject {
  readonly envFiles: EnvFileService;
  readonly root: string;
  readonly nested: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  /** Put a dotenv file holding `entries`, in order, at `path`. */
  readonly plant: (
    path: string,
    entries: ReadonlyArray<EnvEntry>,
  ) => Effect.Effect<void>;
  /** Put a dotenv file at `path` in which the value of `key` opens a quote and never closes it. */
  readonly plantUnterminated: (
    path: string,
    key: string,
  ) => Effect.Effect<void>;
}

export const envFileContract = defineContract<EnvFileSubject>("EnvFile", {
  "find has nothing when no .env exists up to the top": (s) =>
    Effect.gen(function* () {
      expect(yield* s.envFiles.find()).toEqual(Option.none());
    }),

  "find returns a .env above the working directory": (s) =>
    Effect.gen(function* () {
      const path = s.join(s.root, ".env");
      yield* s.plant(path, [{ key: "A", value: "1" }]);
      expect(yield* s.envFiles.find()).toEqual(Option.some(path));
    }),

  "find prefers the .env nearest the working directory": (s) =>
    Effect.gen(function* () {
      yield* s.plant(s.join(s.root, ".env"), [{ key: "A", value: "far" }]);
      const near = s.join(s.nested, ".env");
      yield* s.plant(near, [{ key: "A", value: "near" }]);
      expect(yield* s.envFiles.find()).toEqual(Option.some(near));
    }),

  "read has nothing for a file that does not exist": (s) =>
    Effect.gen(function* () {
      expect(yield* s.envFiles.read(s.join(s.root, ".env"))).toEqual(
        Option.none(),
      );
    }),

  "read returns the entries in file order, keeping a repeated key": (s) =>
    Effect.gen(function* () {
      const path = s.join(s.root, "custom.env");
      const entries = [
        { key: "ZEBRA", value: "last-letter-first" },
        { key: "API_URL", value: "https://example.test/v1" },
        { key: "ZEBRA", value: "again" },
        { key: "EMPTY", value: "" },
      ];
      yield* s.plant(path, entries);
      expect(yield* s.envFiles.read(path)).toEqual(Option.some(entries));
    }),

  "read fails with EnvFileMalformed, naming the path and the key, on a quote left open":
    (s) =>
      Effect.gen(function* () {
        const path = s.join(s.root, ".env");
        yield* s.plantUnterminated(path, "BROKEN");
        const failure = yield* Effect.flip(s.envFiles.read(path));
        expect(failure._tag).toBe("EnvFileMalformed");
        expect(failure.path).toBe(path);
        expect(failure.unterminated).toEqual(["BROKEN"]);
      }),
});

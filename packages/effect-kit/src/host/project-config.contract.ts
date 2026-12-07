import { expect } from "bun:test";
import { Effect, Option } from "effect";
import { defineContract } from "../testing/contract.ts";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfigService,
} from "./project-config.ts";

/**
 * What a `ProjectConfig` contract case is handed. The service's working
 * directory is `nested`, below `root`; no `bunny.jsonc` exists in either or
 * above at the start.
 */
export interface ProjectConfigSubject {
  readonly config: ProjectConfigService;
  readonly root: string;
  readonly nested: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  /** Put a file holding `text` at `path`. */
  readonly plant: (path: string, text: string) => Effect.Effect<void>;
  /** Put something at `path` that is there and cannot be read as a file; resolves with the system's code for it. */
  readonly plantUnreadable: (path: string) => Effect.Effect<string>;
}

export const projectConfigContract = defineContract<ProjectConfigSubject>(
  "ProjectConfig",
  {
    "directory is the working directory": (s) =>
      Effect.gen(function* () {
        expect(yield* s.config.directory()).toBe(s.nested);
      }),

    "read has nothing when no bunny.jsonc exists up to the top": (s) =>
      Effect.gen(function* () {
        expect(yield* s.config.read()).toEqual(Option.none());
      }),

    "read returns the text as written and the path it was found at": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        const text = '{\n\t// kept\n\t"scripts": {},\n}\n';
        yield* s.plant(path, text);
        expect(yield* s.config.read()).toEqual(Option.some({ text, path }));
      }),

    "read finds a bunny.jsonc above the working directory": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.root, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "{}");
        expect(yield* s.config.read()).toEqual(
          Option.some({ text: "{}", path }),
        );
      }),

    "read prefers the bunny.jsonc nearest the working directory": (s) =>
      Effect.gen(function* () {
        yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), '"far"');
        const near = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(near, '"near"');
        expect(Option.getOrThrow(yield* s.config.read()).path).toBe(near);
      }),

    "read reads the file again on every call": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "1");
        expect(Option.getOrThrow(yield* s.config.read()).text).toBe("1");
        yield* s.plant(path, "2");
        expect(Option.getOrThrow(yield* s.config.read()).text).toBe("2");
      }),

    "the nearest bunny.jsonc that cannot be read is a failure, and is never passed over for one further up":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "{}");
          const near = s.join(s.nested, PROJECT_CONFIG_FILE);
          const code = yield* s.plantUnreadable(near);
          const failure = yield* Effect.flip(s.config.read());
          expect(failure).toMatchObject({
            _tag: "ProjectFileUnavailable",
            path: near,
            operation: "read",
            code,
          });
        }),
  },
);

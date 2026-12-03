import { expect } from "bun:test";
import { Effect, Option } from "effect";
import { defineContract } from "../testing/contract.ts";
import type { ProjectDirectoryService } from "./project-directory.ts";

/**
 * What a `ProjectDirectory` contract case is handed: the service, and the
 * means to arrange and observe the files it acts on. The service's working
 * directory is `nested`, two levels below `root`.
 */
export interface ProjectDirectorySubject {
  readonly projects: ProjectDirectoryService;
  /** A project root. Nothing in it or above it holds a state directory at the start. */
  readonly root: string;
  /** The working directory: a directory under `root`. */
  readonly nested: string;
  /** A directory that is not under `root`. */
  readonly outside: string;
  /** A directory beside `root` whose name begins with `root`'s: `project-backup` beside `project`. */
  readonly sibling: string;
  /** The path from `from`, a directory, to `to`, as a relative link would be written. */
  readonly relative: (from: string, to: string) => string;
  /** Join path segments the way this implementation's paths are built. */
  readonly join: (...segments: ReadonlyArray<string>) => string;
  readonly plantFile: (
    path: string,
    content: string,
    mode: number,
  ) => Effect.Effect<void>;
  /** Make `path` a symbolic link to `target`. */
  readonly plantLink: (path: string, target: string) => Effect.Effect<void>;
  /** The file at `path`, without following a link at `path` itself to a missing file. */
  readonly inspect: (
    path: string,
  ) => Effect.Effect<Option.Option<{ content: string; mode: number }>>;
}

const MANIFEST = "thing.json";
const STATE = ".bunny";

export const projectDirectoryContract = defineContract<ProjectDirectorySubject>(
  "ProjectDirectory",
  {
    "locate finds the nearest directory above the working directory that holds the manifest":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.root, STATE, MANIFEST), "{}", 0o644);
          expect(yield* s.projects.locate(MANIFEST)).toEqual({
            root: s.root,
            found: true,
          });
        }),

    "locate prefers a manifest in the working directory to one above it": (s) =>
      Effect.gen(function* () {
        yield* s.plantFile(s.join(s.root, STATE, MANIFEST), "{}", 0o644);
        yield* s.plantFile(s.join(s.nested, STATE, MANIFEST), "{}", 0o644);
        expect(yield* s.projects.locate(MANIFEST)).toEqual({
          root: s.nested,
          found: true,
        });
      }),

    "locate falls back to the working directory, and says so, when no manifest is found":
      (s) =>
        Effect.gen(function* () {
          expect(yield* s.projects.locate(MANIFEST)).toEqual({
            root: s.nested,
            found: false,
          });
        }),

    "locate ignores a state directory that holds a different manifest": (s) =>
      Effect.gen(function* () {
        yield* s.plantFile(s.join(s.root, STATE, "other.json"), "{}", 0o644);
        expect(yield* s.projects.locate(MANIFEST)).toEqual({
          root: s.nested,
          found: false,
        });
      }),

    "read has nothing for a file that does not exist": (s) =>
      Effect.gen(function* () {
        expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(Option.none());
      }),

    "write creates the state directory, and read returns what was written": (
      s,
    ) =>
      Effect.gen(function* () {
        const written = yield* s.projects.write(s.root, MANIFEST, '{"id":7}\n');
        expect(written).toBe(s.join(s.root, STATE, MANIFEST));
        expect(written).toBe(s.projects.pathOf(s.root, MANIFEST));
        expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(
          Option.some('{"id":7}\n'),
        );
      }),

    "a written file is readable by its owner only": (s) =>
      Effect.gen(function* () {
        const path = yield* s.projects.write(s.root, ".env", "A=1\n");
        expect(yield* s.inspect(path)).toEqual(
          Option.some({ content: "A=1\n", mode: 0o600 }),
        );
      }),

    "rewriting a file that others could read replaces it and narrows its mode":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, STATE, MANIFEST);
          yield* s.plantFile(path, "old", 0o644);
          yield* s.projects.write(s.root, MANIFEST, "new");
          expect(yield* s.inspect(path)).toEqual(
            Option.some({ content: "new", mode: 0o600 }),
          );
        }),

    "write refuses a state directory that is a link out of the project, and writes nothing":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantLink(s.join(s.root, STATE), s.outside);
          const failure = yield* Effect.flip(
            s.projects.write(s.root, MANIFEST, "leak"),
          );
          expect(failure._tag).toBe("UnsafeProjectPath");
          expect(failure.path).toBe(s.join(s.root, STATE, MANIFEST));
          expect(yield* s.inspect(s.join(s.outside, MANIFEST))).toEqual(
            Option.none(),
          );
        }),

    "write refuses a file that is a link out of the project, and leaves its target alone":
      (s) =>
        Effect.gen(function* () {
          const target = s.join(s.outside, "victim");
          yield* s.plantFile(target, "untouched", 0o644);
          yield* s.plantFile(s.join(s.root, STATE, "keep"), "", 0o644);
          yield* s.plantLink(s.join(s.root, STATE, MANIFEST), target);
          const failure = yield* Effect.flip(
            s.projects.write(s.root, MANIFEST, "leak"),
          );
          expect(failure._tag).toBe("UnsafeProjectPath");
          expect(yield* s.inspect(target)).toEqual(
            Option.some({ content: "untouched", mode: 0o644 }),
          );
        }),

    "write refuses a link out of the project whose target does not exist yet": (
      s,
    ) =>
      Effect.gen(function* () {
        const target = s.join(s.outside, "not-yet");
        yield* s.plantFile(s.join(s.root, STATE, "keep"), "", 0o644);
        yield* s.plantLink(s.join(s.root, STATE, MANIFEST), target);
        const failure = yield* Effect.flip(
          s.projects.write(s.root, MANIFEST, "leak"),
        );
        expect(failure._tag).toBe("UnsafeProjectPath");
        expect(yield* s.inspect(target)).toEqual(Option.none());
      }),

    "write refuses a state directory linked to a sibling whose name begins with the project's":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.sibling, "keep"), "", 0o644);
          yield* s.plantLink(s.join(s.root, STATE), s.sibling);
          const failure = yield* Effect.flip(
            s.projects.write(s.root, MANIFEST, "leak"),
          );
          expect(failure._tag).toBe("UnsafeProjectPath");
          expect(yield* s.inspect(s.join(s.sibling, MANIFEST))).toEqual(
            Option.none(),
          );
        }),

    "write refuses a relative link out of the project, read from the link's own directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.outside, "keep"), "", 0o644);
          yield* s.plantLink(
            s.join(s.root, STATE),
            s.relative(s.root, s.outside),
          );
          const failure = yield* Effect.flip(
            s.projects.write(s.root, MANIFEST, "leak"),
          );
          expect(failure._tag).toBe("UnsafeProjectPath");
          expect(yield* s.inspect(s.join(s.outside, MANIFEST))).toEqual(
            Option.none(),
          );
        }),

    "write follows a relative link that stays inside the project": (s) =>
      Effect.gen(function* () {
        const real = s.join(s.root, "state");
        yield* s.plantFile(s.join(real, "keep"), "", 0o644);
        yield* s.plantLink(s.join(s.root, STATE), s.relative(s.root, real));
        yield* s.projects.write(s.root, MANIFEST, "inside");
        expect(yield* s.inspect(s.join(real, MANIFEST))).toEqual(
          Option.some({ content: "inside", mode: 0o600 }),
        );
      }),

    "write and remove refuse a name that is not one file name": (s) =>
      Effect.gen(function* () {
        yield* s.plantFile(s.join(s.root, "victim"), "untouched", 0o644);
        for (const name of [
          "../victim",
          "../../escaped",
          "nested/file",
          "..",
          ".",
          "",
        ]) {
          const written = yield* Effect.flip(
            s.projects.write(s.root, name, "leak"),
          );
          expect([name, written._tag]).toEqual([name, "UnsafeProjectPath"]);
          const removed = yield* Effect.flip(s.projects.remove(s.root, name));
          expect([name, removed._tag]).toEqual([name, "UnsafeProjectPath"]);
        }
        expect(yield* s.inspect(s.join(s.root, "victim"))).toEqual(
          Option.some({ content: "untouched", mode: 0o644 }),
        );
      }),

    "write follows a state directory linked to a directory inside the project":
      (s) =>
        Effect.gen(function* () {
          const real = s.join(s.root, "state");
          yield* s.plantFile(s.join(real, "keep"), "", 0o644);
          yield* s.plantLink(s.join(s.root, STATE), real);
          yield* s.projects.write(s.root, MANIFEST, "inside");
          expect(yield* s.inspect(s.join(real, MANIFEST))).toEqual(
            Option.some({ content: "inside", mode: 0o600 }),
          );
          expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(
            Option.some("inside"),
          );
        }),

    "remove deletes a file and says whether there was one": (s) =>
      Effect.gen(function* () {
        yield* s.projects.write(s.root, MANIFEST, "{}");
        expect(yield* s.projects.remove(s.root, MANIFEST)).toBe(true);
        expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(Option.none());
        expect(yield* s.projects.remove(s.root, MANIFEST)).toBe(false);
      }),

    "remove refuses a state directory that is a link out of the project": (s) =>
      Effect.gen(function* () {
        const target = s.join(s.outside, MANIFEST);
        yield* s.plantFile(target, "untouched", 0o644);
        yield* s.plantLink(s.join(s.root, STATE), s.outside);
        const failure = yield* Effect.flip(s.projects.remove(s.root, MANIFEST));
        expect(failure._tag).toBe("UnsafeProjectPath");
        expect(yield* s.inspect(target)).toEqual(
          Option.some({ content: "untouched", mode: 0o644 }),
        );
      }),
  },
);

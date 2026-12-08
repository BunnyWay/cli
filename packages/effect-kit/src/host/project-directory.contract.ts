import { expect } from "bun:test";
import { Effect, Option } from "effect";
import { defineContract } from "../testing/contract.ts";
import {
  PLAIN_FILE_LIMIT,
  type ProjectDirectoryService,
  ProjectFileNotPlain,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "./project-directory.ts";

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

/** An attempt of one of the two operations that act on a file they must know. */
type Acting = Effect.Effect<
  unknown,
  UnsafeProjectPath | ProjectFileNotPlain | ProjectFileUnavailable
>;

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

    "a directory where the file should be: read and write fail with the system's code, and nothing is changed":
      (s) =>
        Effect.gen(function* () {
          const inside = s.join(s.root, STATE, MANIFEST, "inside");
          yield* s.plantFile(inside, "untouched", 0o644);
          const path = s.join(s.root, STATE, MANIFEST);
          const attempts: ReadonlyArray<
            readonly [
              ProjectFileUnavailable["operation"],
              Effect.Effect<
                unknown,
                UnsafeProjectPath | ProjectFileUnavailable
              >,
            ]
          > = [
            ["read", s.projects.read(s.root, MANIFEST)],
            ["write", s.projects.write(s.root, MANIFEST, "new")],
          ];
          for (const [operation, attempt] of attempts) {
            const failure = yield* Effect.flip(attempt);
            expect([operation, failure._tag]).toEqual([
              operation,
              "ProjectFileUnavailable",
            ]);
            if (failure._tag !== "ProjectFileUnavailable") continue;
            expect(failure.path).toBe(path);
            expect(failure.operation).toBe(operation);
            // The code is the system's, and differs by system for a removal; a word in capitals either way.
            expect(failure.code).toMatch(/^E[A-Z]+$/);
          }
          // The two that act on a file they must know refuse it as what it is: not a file.
          const acting: ReadonlyArray<Acting> = [
            s.projects.readPlain(s.root, MANIFEST),
            s.projects.remove(s.root, MANIFEST),
          ];
          for (const attempt of acting) {
            expect(yield* Effect.flip(attempt)).toEqual(
              new ProjectFileNotPlain({ path, why: "not-file" }),
            );
          }
          expect(yield* s.inspect(inside)).toEqual(
            Option.some({ content: "untouched", mode: 0o644 }),
          );
        }),

    "a file where the state directory should be: nothing is read, nothing is there to remove, and a write fails with the system's code":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.root, STATE), "a file", 0o644);
          expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(
            Option.none(),
          );
          expect(yield* s.projects.readPlain(s.root, MANIFEST)).toEqual(
            Option.none(),
          );
          expect(yield* s.projects.remove(s.root, MANIFEST)).toBe(false);
          const failure = yield* Effect.flip(
            s.projects.write(s.root, MANIFEST, "new"),
          );
          expect(failure).toMatchObject({
            _tag: "ProjectFileUnavailable",
            operation: "write",
            path: s.join(s.root, STATE, MANIFEST),
          });
          expect(yield* s.inspect(s.join(s.root, STATE))).toEqual(
            Option.some({ content: "a file", mode: 0o644 }),
          );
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

    "readPlain returns a plain file's text, and none where there is no file or no state directory":
      (s) =>
        Effect.gen(function* () {
          expect(yield* s.projects.readPlain(s.root, MANIFEST)).toEqual(
            Option.none(),
          );
          yield* s.projects.write(s.root, MANIFEST, "{}");
          expect(yield* s.projects.readPlain(s.root, "other.json")).toEqual(
            Option.none(),
          );
          expect(yield* s.projects.readPlain(s.root, MANIFEST)).toEqual(
            Option.some("{}"),
          );
        }),

    "readPlain and remove refuse a name that is not one file name": (s) =>
      Effect.gen(function* () {
        yield* s.plantFile(s.join(s.root, "up.json"), "untouched", 0o644);
        const acting: ReadonlyArray<Acting> = [
          s.projects.readPlain(s.root, "../up.json"),
          s.projects.remove(s.root, "../up.json"),
        ];
        for (const attempt of acting) {
          expect((yield* Effect.flip(attempt))._tag).toBe("UnsafeProjectPath");
        }
        expect(yield* s.inspect(s.join(s.root, "up.json"))).toEqual(
          Option.some({ content: "untouched", mode: 0o644 }),
        );
      }),

    "a state directory that is a link, out of the project or inside it: readPlain and remove refuse, and what it leads to stays":
      (s) =>
        Effect.gen(function* () {
          for (const [root, directory] of [
            [s.root, s.outside],
            [s.nested, s.join(s.root, "elsewhere")],
          ] as const) {
            const target = s.join(directory, MANIFEST);
            yield* s.plantFile(target, '{"id":1}', 0o644);
            yield* s.plantLink(s.join(root, STATE), directory);
            const refusal = new ProjectFileNotPlain({
              path: s.join(root, STATE, MANIFEST),
              why: "directory-link",
            });
            expect(
              yield* Effect.flip(s.projects.readPlain(root, MANIFEST)),
            ).toEqual(refusal);
            expect(
              yield* Effect.flip(s.projects.remove(root, MANIFEST)),
            ).toEqual(refusal);
            expect(yield* s.inspect(target)).toEqual(
              Option.some({ content: '{"id":1}', mode: 0o644 }),
            );
          }
        }),

    "a file that is a link to a file inside the project: readPlain and remove refuse, and both the link and its target stay":
      (s) =>
        Effect.gen(function* () {
          const target = s.join(s.root, "kept.json");
          yield* s.plantFile(target, '{"id":1}', 0o644);
          yield* s.projects.write(s.root, "other.json", "{}");
          const path = s.join(s.root, STATE, MANIFEST);
          yield* s.plantLink(path, target);
          const refusal = new ProjectFileNotPlain({ path, why: "link" });
          expect(
            yield* Effect.flip(s.projects.readPlain(s.root, MANIFEST)),
          ).toEqual(refusal);
          expect(
            yield* Effect.flip(s.projects.remove(s.root, MANIFEST)),
          ).toEqual(refusal);
          expect(yield* s.inspect(target)).toEqual(
            Option.some({ content: '{"id":1}', mode: 0o644 }),
          );
          // The link is still there: `read`, which follows it, finds the target's text.
          expect(yield* s.projects.read(s.root, MANIFEST)).toEqual(
            Option.some('{"id":1}'),
          );
        }),

    "a file read as plain and then replaced by a link: remove refuses, and the link's target stays":
      (s) =>
        Effect.gen(function* () {
          const target = s.join(s.root, "kept.json");
          yield* s.plantFile(target, "untouched", 0o644);
          yield* s.projects.write(s.root, MANIFEST, "{}");
          expect(yield* s.projects.readPlain(s.root, MANIFEST)).toEqual(
            Option.some("{}"),
          );
          expect(yield* s.projects.remove(s.root, MANIFEST)).toBe(true);
          yield* s.plantLink(s.join(s.root, STATE, MANIFEST), target);
          expect(
            (yield* Effect.flip(s.projects.remove(s.root, MANIFEST)))._tag,
          ).toBe("ProjectFileNotPlain");
          expect(yield* s.inspect(target)).toEqual(
            Option.some({ content: "untouched", mode: 0o644 }),
          );
        }),

    "readPlain reads a file of the limit and refuses one a byte longer, counted in bytes":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, STATE, MANIFEST);
          const tooLong = new ProjectFileNotPlain({ path, why: "too-long" });
          yield* s.projects.write(
            s.root,
            MANIFEST,
            "a".repeat(PLAIN_FILE_LIMIT),
          );
          expect(
            Option.map(
              yield* s.projects.readPlain(s.root, MANIFEST),
              (text) => text.length,
            ),
          ).toEqual(Option.some(PLAIN_FILE_LIMIT));
          yield* s.projects.write(
            s.root,
            MANIFEST,
            "a".repeat(PLAIN_FILE_LIMIT + 1),
          );
          expect(
            yield* Effect.flip(s.projects.readPlain(s.root, MANIFEST)),
          ).toEqual(tooLong);
          // Two bytes each: half as many characters fill the limit.
          const half = PLAIN_FILE_LIMIT / 2;
          yield* s.projects.write(s.root, MANIFEST, "é".repeat(half));
          expect(
            Option.map(
              yield* s.projects.readPlain(s.root, MANIFEST),
              (text) => text.length,
            ),
          ).toEqual(Option.some(half));
          yield* s.projects.write(s.root, MANIFEST, "é".repeat(half + 1));
          expect(
            yield* Effect.flip(s.projects.readPlain(s.root, MANIFEST)),
          ).toEqual(tooLong);
          // A removal does not ask how long the file is.
          expect(yield* s.projects.remove(s.root, MANIFEST)).toBe(true);
        }),
  },
);

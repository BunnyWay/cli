import { expect } from "bun:test";
import { Effect, Either, Exit, Option } from "effect";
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
  /** Take away what is at `path`. */
  readonly remove: (path: string) => Effect.Effect<void>;
  /** Make the file at `path` one the process may not write; resolves with the system's code for that. */
  readonly refuseWrites: (path: string) => Effect.Effect<string>;
  /** The text at `path` now, read by other means than the service. */
  readonly textAt: (path: string) => Effect.Effect<string>;
  /** False where the process writes what it may not (root): the cases about a refused write are skipped there. */
  readonly refusalsHold: boolean;
}

/** The file a `read` answers, which must be there. */
const found = (s: ProjectConfigSubject) =>
  Effect.map(s.config.read(), Option.getOrThrow);

const keep = (text: string) => Either.right(text);

// Not held by these clauses, and said so that nobody reads them as held: that the file keeps its owner; what becomes of bytes that are not valid UTF-8; and, in memory, "the code a rewrite gives", which there is the fake agreeing with itself. The live rows hold the mode, the names and the link.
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

    "what read answers cannot be changed": (s) =>
      Effect.gen(function* () {
        yield* s.plant(s.join(s.nested, PROJECT_CONFIG_FILE), "{}");
        expect(Object.isFrozen(yield* found(s))).toBe(true);
      }),

    "readHere answers the bunny.jsonc of the working directory, as read does": (
      s,
    ) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        const text = '{\n\t// kept\n\t"scripts": {},\n}\n';
        yield* s.plant(path, text);
        const here = yield* s.config.readHere();
        expect(here).toEqual(Option.some({ text, path }));
        expect(here).toEqual(yield* s.config.read());
        expect(Object.isFrozen(Option.getOrThrow(here))).toBe(true);
      }),

    "readHere has nothing when the working directory has no bunny.jsonc, though one is above":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "above");
          expect(yield* s.config.readHere()).toEqual(Option.none());
          // Control: the search upward does find the one above.
          expect(Option.getOrThrow(yield* s.config.read()).text).toBe("above");
        }),

    "readHere has nothing when no bunny.jsonc exists up to the top": (s) =>
      Effect.gen(function* () {
        expect(yield* s.config.readHere()).toEqual(Option.none());
      }),

    "readHere fails on a bunny.jsonc here that cannot be read, as read does": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "{}");
        const here = s.join(s.nested, PROJECT_CONFIG_FILE);
        const code = yield* s.plantUnreadable(here);
        const failure = yield* Effect.flip(s.config.readHere());
        expect(failure).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: here,
          operation: "read",
          code,
        });
        expect(failure).toEqual(yield* Effect.flip(s.config.read()));
      }),

    "what readHere hands out is the service's own: writable, rewrite and directoryOf take it":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "above");
          yield* s.plant(path, "here");
          const file = Option.getOrThrow(yield* s.config.readHere());
          yield* s.config.writable(file);
          expect(yield* s.config.directoryOf(file)).toBe(s.nested);
          const answer = yield* s.config.rewrite(file, (text) =>
            keep(`${text}, rewritten`),
          );
          expect(answer).toEqual(Option.none());
          expect(yield* s.textAt(path)).toBe("here, rewritten");
          expect(yield* s.textAt(s.join(s.root, PROJECT_CONFIG_FILE))).toBe(
            "above",
          );
        }),

    "readHere reads the file again on every call, and every object it answered stays known":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "1");
          const first = Option.getOrThrow(yield* s.config.readHere());
          yield* s.plant(path, "2");
          const second = Option.getOrThrow(yield* s.config.readHere());
          expect([first.text, second.text]).toEqual(["1", "2"]);
          yield* s.config.rewrite(first, () => keep("a"));
          yield* s.config.rewrite(second, () => keep("b"));
          expect(yield* s.textAt(path)).toBe("b");
        }),

    "rewrite writes what change answers, and read then answers it at the same path":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "before");
          const file = yield* found(s);
          const answer = yield* s.config.rewrite(file, (text) =>
            keep(`${text} and after`),
          );
          expect(answer).toEqual(Option.none());
          expect(yield* s.textAt(path)).toBe("before and after");
          expect(yield* s.config.read()).toEqual(
            Option.some({ text: "before and after", path }),
          );
        }),

    "change is handed the text as it is now, not as it was read": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "old");
        const file = yield* found(s);
        yield* s.plant(path, "new");
        const seen: string[] = [];
        yield* s.config.rewrite(file, (text) => {
          seen.push(text);
          return keep(text);
        });
        expect(seen).toEqual(["new"]);
      }),

    "a change that refuses writes nothing, and its refusal is the answer": (
      s,
    ) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "kept");
        const file = yield* found(s);
        const answer = yield* s.config.rewrite(file, () =>
          Either.left("not this"),
        );
        expect(answer).toEqual(Option.some("not this"));
        expect(yield* s.textAt(path)).toBe("kept");
      }),

    "a change that throws is a defect of its caller, never a failure of the file, and nothing is written":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "kept");
          const exit = yield* Effect.exit(
            s.config.rewrite(yield* found(s), () => {
              throw new Error("a defect of the caller");
            }),
          );
          expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
          expect(yield* s.textAt(path)).toBe("kept");
        }),

    "a shorter text over a longer one leaves only the shorter": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "0123456789");
        yield* s.config.rewrite(yield* found(s), () => keep("ab"));
        expect(yield* s.textAt(path)).toBe("ab");
      }),

    "a longer text over a shorter one is written whole, from the start": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "ab");
        yield* s.config.rewrite(yield* found(s), () => keep("0123456789"));
        expect(yield* s.textAt(path)).toBe("0123456789");
      }),

    "text that is not ASCII is written whole: its length is counted as it is stored":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "é€");
          yield* s.config.rewrite(yield* found(s), (text) =>
            keep(`${text}é€ü`),
          );
          expect(yield* s.textAt(path)).toBe("é€é€ü");
        }),

    "rewrite after the file is gone fails, makes no file, and does not turn to one further up":
      (s) =>
        Effect.gen(function* () {
          const above = s.join(s.root, PROJECT_CONFIG_FILE);
          const near = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(above, "above");
          yield* s.plant(near, "near");
          const file = yield* found(s);
          yield* s.remove(near);
          const called: string[] = [];
          const failure = yield* Effect.flip(
            s.config.rewrite(file, (text) => {
              called.push(text);
              return keep("written");
            }),
          );
          expect(failure).toMatchObject({
            _tag: "ProjectFileUnavailable",
            path: near,
            operation: "write",
            code: "ENOENT",
          });
          expect(called).toEqual([]);
          expect(yield* s.textAt(above)).toBe("above");
          // Nothing was made at the path: the search now finds the one above.
          expect(Option.getOrThrow(yield* s.config.read()).path).toBe(above);
        }),

    "a file the process may not write: writable and rewrite fail with the system's code, and the text stays":
      (s) =>
        Effect.gen(function* () {
          if (!s.refusalsHold) return;
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "kept");
          const file = yield* found(s);
          const code = yield* s.refuseWrites(path);
          const expected = {
            _tag: "ProjectFileUnavailable",
            path,
            operation: "write",
            code,
          };
          expect(yield* Effect.flip(s.config.writable(file))).toMatchObject(
            expected,
          );
          const called: string[] = [];
          expect(
            yield* Effect.flip(
              s.config.rewrite(file, (text) => {
                called.push(text);
                return keep("written");
              }),
            ),
          ).toMatchObject(expected);
          expect(called).toEqual([]);
          expect(yield* s.textAt(path)).toBe("kept");
        }),

    "writable answers for a file the process may write, and changes nothing": (
      s,
    ) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "kept");
        yield* s.config.writable(yield* found(s));
        expect(yield* s.textAt(path)).toBe("kept");
      }),

    "writable after the file is gone fails": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "x");
        const file = yield* found(s);
        yield* s.remove(path);
        expect(yield* Effect.flip(s.config.writable(file))).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path,
          operation: "write",
          code: "ENOENT",
        });
      }),

    "an object no read answered is a defect, for writable, for rewrite and for directoryOf, and nothing is written":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "kept");
          const genuine = yield* found(s);
          // A plain copy of a genuine object, naming a file that exists.
          const copy = { text: genuine.text, path: genuine.path };
          const rewritten = yield* Effect.exit(
            s.config.rewrite(copy, () => keep("written")),
          );
          const asked = yield* Effect.exit(s.config.writable(copy));
          const where = yield* Effect.exit(s.config.directoryOf(copy));
          expect(Exit.isFailure(where) && where.cause._tag).toBe("Die");
          expect(Exit.isFailure(rewritten) && Exit.isFailure(asked)).toBe(true);
          expect(Exit.isFailure(rewritten) && rewritten.cause._tag).toBe("Die");
          expect(Exit.isFailure(asked) && asked.cause._tag).toBe("Die");
          expect(yield* s.textAt(path)).toBe("kept");
        }),

    "directoryOf is the directory the file was found in, from the working directory and from below it":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "above");
          expect(yield* s.config.directoryOf(yield* found(s))).toBe(s.root);
          yield* s.plant(s.join(s.nested, PROJECT_CONFIG_FILE), "here");
          expect(yield* s.config.directoryOf(yield* found(s))).toBe(s.nested);
        }),

    "after an attempt to change a handed-out object's path, rewrite goes to the path that was read":
      (s) =>
        Effect.gen(function* () {
          const read = s.join(s.nested, PROJECT_CONFIG_FILE);
          const other = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plant(other, "other");
          yield* s.plant(read, "read");
          const file = yield* found(s);
          // Passes the compiler against `readonly`. Whether it throws or not, the path the service remembered is the one written.
          try {
            Object.assign(file, { path: other });
          } catch {
            // Frozen: the attempt is refused.
          }
          yield* s.config.rewrite(file, () => keep("written"));
          expect(yield* s.textAt(read)).toBe("written");
          expect(yield* s.textAt(other)).toBe("other");
        }),

    "every object a read answered stays known, the earlier ones too": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.plant(path, "a");
        const first = yield* found(s);
        const second = yield* found(s);
        expect(first).not.toBe(second);
        yield* s.config.rewrite(first, () => keep("b"));
        yield* s.config.rewrite(second, () => keep("c"));
        expect(yield* s.textAt(path)).toBe("c");
      }),
  },
);

import { expect } from "bun:test";
import { Effect, Either, Exit, Option } from "effect";
import { defineContract } from "../testing/contract.ts";
import {
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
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
  /** The names in `directory`, in order, read by other means than the service. */
  readonly listing: (directory: string) => Effect.Effect<ReadonlyArray<string>>;
  /** Make the working directory one in which the process may make no file; resolves with the system's code for that. */
  readonly refuseCreation: () => Effect.Effect<string>;
  /** Put a symbolic link at `path` leading to `target` (absolute, or relative to the link's directory), in place of whatever was there. */
  readonly plantLink: (path: string, target: string) => Effect.Effect<void>;
  /** A service over the same world as `config`, working in `nested`, bound to `path`: an absolute path of any name, or a relative one, handed on as it is. */
  readonly bind: (path: string) => ProjectConfigService;
  /** Put a directory at `path`, with something in it. */
  readonly plantDirectory: (path: string) => Effect.Effect<void>;
  /** Make the file at `path` one the process may not read; resolves with the system's code for that. */
  readonly refuseReads: (path: string) => Effect.Effect<string>;
  /** Make `directory` one in which the process may make no file; resolves with the system's code for that. */
  readonly refuseCreationIn: (directory: string) => Effect.Effect<string>;
}

/** The file a `read` answers, which must be there. */
const found = (s: ProjectConfigSubject) =>
  Effect.map(s.config.read(), Option.getOrThrow);

const keep = (text: string) => Either.right(text);

// Not held by these clauses, and said so that nobody reads them as held: that the file keeps its owner; what becomes of bytes that are not valid UTF-8; and, in memory, "the code a rewrite gives", which there is the fake agreeing with itself. The live rows hold the mode, the names and the link.
// Of `readPlainIn`, `createIn` and `readAbove`, the live rows hold besides: a link or a pipe put at the name between the look and the open, a file that grows after it was asked, each descriptor closed, and that `readAbove` reads nothing (a pipe above, a file nobody may read, a directory nobody may enter).
// Of `createHere` and `creatableHere`, the in-memory run cannot hold, and the live rows do: that the name is made in one exclusive opening (in memory there is no opening, only a map looked at and then set); what is refused for a symbolic link, wherever it leads; the mode of the new file under the process's umask; what a write the system cuts short leaves; a working directory that is gone. In memory the code of a directory that takes no file is the fake's own, given back to it.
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
        expect<unknown>(failure).toEqual(yield* Effect.flip(s.config.read()));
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

    "createHere makes the working directory's bunny.jsonc with the text, and readHere then answers it":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const text = '{\n  "name": "é€"\n}\n';
          const made = yield* s.config.createHere(text);
          expect(made).toEqual({ text, path });
          expect(yield* s.textAt(path)).toBe(text);
          expect(yield* s.config.readHere()).toEqual(
            Option.some({ text, path }),
          );
          expect(yield* s.listing(s.nested)).toEqual([PROJECT_CONFIG_FILE]);
        }),

    "what createHere answers is the service's own: it cannot be changed, writable, rewrite and directoryOf take it, and a copy of it is a defect":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const made = yield* s.config.createHere("made");
          expect(Object.isFrozen(made)).toBe(true);
          yield* s.config.writable(made);
          expect(yield* s.config.directoryOf(made)).toBe(s.nested);
          expect(
            yield* s.config.rewrite(made, (text) => keep(`${text}, rewritten`)),
          ).toEqual(Option.none());
          expect(yield* s.textAt(path)).toBe("made, rewritten");
          const copy = { text: made.text, path: made.path };
          const where = yield* Effect.exit(s.config.directoryOf(copy));
          expect(Exit.isFailure(where) && where.cause._tag).toBe("Die");
        }),

    "createHere does nothing until it is run: building it makes no file and decides nothing, and each run is an attempt of its own":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const built = s.config.createHere("ours");
          expect(yield* s.listing(s.nested)).toEqual([]);
          expect(yield* s.config.readHere()).toEqual(Option.none());
          // Nothing was looked at when it was built: a file that takes the name before the run is what the run meets.
          yield* s.plant(path, "theirs");
          expect(yield* Effect.flip(built)).toMatchObject({
            path,
            operation: "write",
            code: "EEXIST",
          });
          expect(yield* s.textAt(path)).toBe("theirs");
          // And with the name free again, the same effect makes the file.
          yield* s.remove(path);
          expect(yield* built).toEqual({ text: "ours", path });
          expect(yield* s.textAt(path)).toBe("ours");
        }),

    "bound: createHere and creatableHere do nothing until they are run: building them makes no file and decides nothing, and each run is an attempt of its own":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, "scripts.jsonc");
          const bound = s.bind(path);
          const built = bound.createHere("ours");
          const asked = bound.creatableHere();
          expect(yield* s.listing(s.nested)).toEqual([]);
          // Nothing was looked at when they were built: a file that takes the name before the run is what the run meets.
          yield* s.plant(path, "theirs");
          const expected = { path, operation: "write", code: "EEXIST" };
          expect(yield* Effect.flip(asked)).toMatchObject(expected);
          expect(yield* Effect.flip(built)).toMatchObject(expected);
          expect(yield* s.textAt(path)).toBe("theirs");
          // And with the name free again, the same effects answer yes and make the file.
          yield* s.remove(path);
          yield* asked;
          expect(yield* built).toEqual({ text: "ours", path });
          expect(yield* s.textAt(path)).toBe("ours");
        }),

    "createHere with a file of that name there fails with EEXIST, and the file is as it was":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "theirs");
          expect(yield* Effect.flip(s.config.createHere("ours"))).toMatchObject(
            {
              _tag: "ProjectFileUnavailable",
              path,
              operation: "write",
              code: "EEXIST",
            },
          );
          expect(yield* s.textAt(path)).toBe("theirs");
        }),

    "createHere a second time fails with EEXIST: the first text stays": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.config.createHere("first");
        expect(yield* Effect.flip(s.config.createHere("second"))).toMatchObject(
          { operation: "write", code: "EEXIST" },
        );
        expect(yield* s.textAt(path)).toBe("first");
      }),

    "createHere with something of that name that is not a file fails with EEXIST, as creatableHere does":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plantUnreadable(path);
          const expected = {
            _tag: "ProjectFileUnavailable",
            path,
            operation: "write",
            code: "EEXIST",
          };
          expect(yield* Effect.flip(s.config.creatableHere())).toMatchObject(
            expected,
          );
          expect(yield* Effect.flip(s.config.createHere("ours"))).toMatchObject(
            expected,
          );
        }),

    "a bunny.jsonc above neither refuses createHere nor is touched": (s) =>
      Effect.gen(function* () {
        const above = s.join(s.root, PROJECT_CONFIG_FILE);
        yield* s.plant(above, "above");
        yield* s.config.creatableHere();
        const made = yield* s.config.createHere("here");
        expect(made.path).toBe(s.join(s.nested, PROJECT_CONFIG_FILE));
        expect(yield* s.textAt(above)).toBe("above");
        // The nearest file is now the one that was made.
        expect(Option.getOrThrow(yield* s.config.read()).text).toBe("here");
      }),

    "creatableHere answers for a directory a file can be made in, and changes nothing there: the directory lists the same before and after":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.nested, "other.txt"), "kept");
          const before = yield* s.listing(s.nested);
          yield* s.config.creatableHere();
          yield* s.config.creatableHere();
          expect(yield* s.listing(s.nested)).toEqual(before);
          expect(before).toEqual(["other.txt"]);
          expect(yield* s.config.readHere()).toEqual(Option.none());
        }),

    "creatableHere fails with EEXIST once a bunny.jsonc is there": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.nested, PROJECT_CONFIG_FILE);
        yield* s.config.creatableHere();
        yield* s.plant(path, "theirs");
        expect(yield* Effect.flip(s.config.creatableHere())).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path,
          operation: "write",
          code: "EEXIST",
        });
        expect(yield* s.textAt(path)).toBe("theirs");
      }),

    "a yes from creatableHere can be stale: a createHere after something took the name is refused, and what took it stays":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.config.creatableHere();
          yield* s.plant(path, "appeared");
          expect(yield* Effect.flip(s.config.createHere("ours"))).toMatchObject(
            { path, operation: "write", code: "EEXIST" },
          );
          expect(yield* s.textAt(path)).toBe("appeared");
        }),

    "a directory in which no file can be made: creatableHere and createHere fail with the system's code, and nothing is made":
      (s) =>
        Effect.gen(function* () {
          if (!s.refusalsHold) return;
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const code = yield* s.refuseCreation();
          const expected = {
            _tag: "ProjectFileUnavailable",
            path,
            operation: "write",
            code,
          };
          expect(yield* Effect.flip(s.config.creatableHere())).toMatchObject(
            expected,
          );
          expect(yield* Effect.flip(s.config.createHere("ours"))).toMatchObject(
            expected,
          );
          expect(yield* s.listing(s.nested)).toEqual([]);
          expect(yield* s.config.readHere()).toEqual(Option.none());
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

    "readPlainIn answers the bunny.jsonc of the directory handed in, another than the working one, and nothing of the working one":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plant(s.join(s.nested, PROJECT_CONFIG_FILE), "here");
          yield* s.plant(path, "there");
          const file = yield* s.config.readPlainIn(s.root);
          expect(file).toEqual(Option.some({ text: "there", path }));
          expect(Object.isFrozen(Option.getOrThrow(file))).toBe(true);
        }),

    "readPlainIn has nothing when nothing in the directory has the name, though one is above":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "above");
          expect(yield* s.config.readPlainIn(s.nested)).toEqual(Option.none());
        }),

    "what readPlainIn hands out is the service's own: writable, rewrite and directoryOf take it, and directoryOf is the directory handed in":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plant(path, "kept");
          const file = Option.getOrThrow(yield* s.config.readPlainIn(s.root));
          yield* s.config.writable(file);
          expect(yield* s.config.directoryOf(file)).toBe(s.root);
          expect(
            yield* s.config.rewrite(file, (text) => keep(`${text}, rewritten`)),
          ).toEqual(Option.none());
          expect(yield* s.textAt(path)).toBe("kept, rewritten");
        }),

    "readPlainIn refuses a symbolic link, one to a file, one that leads nowhere and one to a directory, and reads nothing through it":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(target, "theirs");
          for (const leads of [target, s.join(s.root, "absent"), s.root]) {
            yield* s.plantLink(path, leads);
            expect(
              yield* Effect.flip(s.config.readPlainIn(s.nested)),
            ).toMatchObject({ _tag: "ProjectFileNotPlain", path, why: "link" });
          }
          expect(yield* s.textAt(target)).toBe("theirs");
        }),

    "read and readHere follow a link at the name, and a rewrite of what they handed out goes to what it leads to":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(target, "theirs");
          yield* s.plantLink(path, target);
          const here = Option.getOrThrow(yield* s.config.readHere());
          expect(here).toEqual({ text: "theirs", path });
          expect(yield* s.config.read()).toEqual(Option.some(here));
          yield* s.config.rewrite(here, (text) => keep(`${text}, rewritten`));
          expect(yield* s.textAt(target)).toBe("theirs, rewritten");
        }),

    "a link that leads nowhere: read fails with ENOENT, and is not passed over":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), "above");
          yield* s.plantLink(path, s.join(s.root, "absent"));
          expect(yield* Effect.flip(s.config.read())).toMatchObject({
            path,
            operation: "read",
            code: "ENOENT",
          });
        }),

    "a link put at the name after readPlainIn: rewrite fails with ELOOP and writes nothing, here or where it leads":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(path, "plain");
          yield* s.plant(target, "theirs");
          const file = Option.getOrThrow(yield* s.config.readPlainIn(s.nested));
          yield* s.plantLink(path, target);
          const called: string[] = [];
          expect(
            yield* Effect.flip(
              s.config.rewrite(file, (text) => {
                called.push(text);
                return keep("written");
              }),
            ),
          ).toMatchObject({ path, operation: "write", code: "ELOOP" });
          expect(called).toEqual([]);
          expect(yield* s.textAt(target)).toBe("theirs");
          expect(yield* Effect.flip(s.config.writable(file))).toMatchObject({
            code: "ELOOP",
          });
        }),

    "control: the same link put at the name after readHere is followed, as a file read through a link is":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(path, "plain");
          yield* s.plant(target, "theirs");
          const file = Option.getOrThrow(yield* s.config.readHere());
          yield* s.plantLink(path, target);
          yield* s.config.rewrite(file, () => keep("written"));
          expect(yield* s.textAt(target)).toBe("written");
        }),

    "readPlainIn reads a file of exactly the bound, counted in bytes, and refuses one byte more":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          // Two bytes a character: the bound falls between characters only when it is counted in bytes.
          const edge = `${"é".repeat((PROJECT_CONFIG_READ_LIMIT - 2) / 2)}ab`;
          yield* s.plant(path, edge);
          expect(
            Option.getOrThrow(yield* s.config.readPlainIn(s.nested)).text,
          ).toBe(edge);
          yield* s.plant(path, `${edge}c`);
          expect(
            yield* Effect.flip(s.config.readPlainIn(s.nested)),
          ).toMatchObject({
            _tag: "ProjectFileNotPlain",
            path,
            why: "too-long",
          });
          // A character of two bytes over the bound in characters' count is under it in nothing.
          yield* s.plant(path, `${"é".repeat(PROJECT_CONFIG_READ_LIMIT / 2)}`);
          expect(
            Option.getOrThrow(yield* s.config.readPlainIn(s.nested)).text
              .length,
          ).toBe(PROJECT_CONFIG_READ_LIMIT / 2);
        }),

    "readPlainIn: something there that cannot be read is a failure with the system's code":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const code = yield* s.plantUnreadable(path);
          expect(
            yield* Effect.flip(s.config.readPlainIn(s.nested)),
          ).toMatchObject({
            _tag: "ProjectFileUnavailable",
            path,
            operation: "read",
            code,
          });
        }),

    "a relative directory is a defect, for readPlainIn, creatableIn, createIn and readAbove":
      (s) =>
        Effect.gen(function* () {
          const runs: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
            s.config.readPlainIn("relative"),
            s.config.creatableIn("relative"),
            s.config.createIn("relative", "text"),
            s.config.readAbove("relative"),
          ];
          for (const run of runs) {
            const exit = yield* Effect.exit(run);
            expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
          }
          expect(yield* s.listing(s.nested)).toEqual([]);
        }),

    "createIn makes the bunny.jsonc of the directory handed in, and directoryOf answers that directory":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.config.creatableIn(s.root);
          const made = yield* s.config.createIn(s.root, "made");
          expect(made).toEqual({ text: "made", path });
          expect(Object.isFrozen(made)).toBe(true);
          expect(yield* s.textAt(path)).toBe("made");
          expect(yield* s.config.directoryOf(made)).toBe(s.root);
          expect(yield* s.listing(s.nested)).toEqual([]);
          yield* s.config.rewrite(made, (text) => keep(`${text}, rewritten`));
          expect(yield* s.textAt(path)).toBe("made, rewritten");
        }),

    "createIn and creatableIn fail with EEXIST for a file, for something that is not a file, and for a link that leads nowhere, and what is there stays":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          const absent = s.join(s.root, "absent");
          const expected = { path, operation: "write", code: "EEXIST" };
          yield* s.plant(path, "theirs");
          expect(
            yield* Effect.flip(s.config.creatableIn(s.root)),
          ).toMatchObject(expected);
          expect(
            yield* Effect.flip(s.config.createIn(s.root, "ours")),
          ).toMatchObject(expected);
          expect(yield* s.textAt(path)).toBe("theirs");
          yield* s.remove(path);
          yield* s.plantUnreadable(path);
          expect(
            yield* Effect.flip(s.config.createIn(s.root, "ours")),
          ).toMatchObject(expected);
          yield* s.plantLink(path, absent);
          expect(
            yield* Effect.flip(s.config.createIn(s.root, "ours")),
          ).toMatchObject(expected);
          expect(yield* s.listing(s.root)).not.toContain("absent");
        }),

    "a directory in which no file can be made: creatableIn and createIn fail with the system's code":
      (s) =>
        Effect.gen(function* () {
          if (!s.refusalsHold) return;
          const code = yield* s.refuseCreation();
          const path = s.join(s.nested, PROJECT_CONFIG_FILE);
          const expected = { path, operation: "write", code };
          expect(
            yield* Effect.flip(s.config.creatableIn(s.nested)),
          ).toMatchObject(expected);
          expect(
            yield* Effect.flip(s.config.createIn(s.nested, "ours")),
          ).toMatchObject(expected);
          expect(yield* s.listing(s.nested)).toEqual([]);
        }),

    "a link put at the name of a file createIn made: rewrite fails with ELOOP, as for readPlainIn's":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.root, PROJECT_CONFIG_FILE);
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(target, "theirs");
          const made = yield* s.config.createIn(s.root, "made");
          yield* s.remove(path);
          yield* s.plantLink(path, target);
          expect(
            yield* Effect.flip(s.config.rewrite(made, () => keep("written"))),
          ).toMatchObject({ code: "ELOOP" });
          expect(yield* s.textAt(target)).toBe("theirs");
        }),

    "readAbove starts at the parent: a bunny.jsonc in the directory handed in is not answered, one in its parent is":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.nested, PROJECT_CONFIG_FILE), "here");
          expect(yield* s.config.readAbove(s.nested)).toEqual(Option.none());
          const above = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plant(above, "above");
          expect(yield* s.config.readAbove(s.nested)).toEqual(
            Option.some(above),
          );
        }),

    "readAbove answers the nearest, by its name alone: a link that leads nowhere and something that cannot be read are found":
      (s) =>
        Effect.gen(function* () {
          const above = s.join(s.root, PROJECT_CONFIG_FILE);
          yield* s.plantLink(above, s.join(s.root, "absent"));
          expect(yield* s.config.readAbove(s.nested)).toEqual(
            Option.some(above),
          );
          yield* s.remove(above);
          yield* s.plantUnreadable(above);
          expect(yield* s.config.readAbove(s.nested)).toEqual(
            Option.some(above),
          );
        }),

    "bound: read answers the named file, of any name, and searches nothing; the unbound service of the same world finds the planted bunny.jsonc":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.root, PROJECT_CONFIG_FILE), '"far"');
          const near = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(near, '"near"');
          const named = s.join(s.nested, "api", "scripts.jsonc");
          yield* s.plant(named, '"named"');
          expect(yield* s.bind(named).read()).toEqual(
            Option.some({ text: '"named"', path: named }),
          );
          expect(Option.getOrThrow(yield* s.config.read()).path).toBe(near);
        }),

    "bound: nothing at the name is ProjectConfigNotAFile nothing; a directory, and a link to one, are ProjectConfigNotAFile directory; a dangling link is ProjectFileUnavailable ENOENT":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(s.join(s.nested, PROJECT_CONFIG_FILE), "{}");
          const absent = s.join(s.nested, "absent");
          expect(yield* Effect.flip(s.bind(absent).read())).toMatchObject({
            _tag: "ProjectConfigNotAFile",
            path: absent,
            found: "nothing",
          });
          const directory = s.join(s.nested, "api");
          yield* s.plantDirectory(directory);
          expect(yield* Effect.flip(s.bind(directory).read())).toMatchObject({
            _tag: "ProjectConfigNotAFile",
            path: directory,
            found: "directory",
          });
          const linked = s.join(s.nested, "linked.jsonc");
          yield* s.plantLink(linked, directory);
          expect(yield* Effect.flip(s.bind(linked).read())).toMatchObject({
            _tag: "ProjectConfigNotAFile",
            path: linked,
            found: "directory",
          });
          const dangling = s.join(s.nested, "target.jsonc");
          yield* s.plantLink(dangling, s.join(s.nested, "missing"));
          expect(yield* Effect.flip(s.bind(dangling).read())).toMatchObject({
            _tag: "ProjectFileUnavailable",
            path: dangling,
            operation: "read",
            code: "ENOENT",
          });
        }),

    "bound: a named file nobody may read is ProjectFileUnavailable EACCES": (
      s,
    ) =>
      Effect.gen(function* () {
        if (!s.refusalsHold) return;
        const named = s.join(s.nested, "scripts.jsonc");
        yield* s.plant(named, "{}");
        const code = yield* s.refuseReads(named);
        expect(code).toBe("EACCES");
        expect(yield* Effect.flip(s.bind(named).read())).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: named,
          operation: "read",
          code,
        });
      }),

    "bound: a link to a file is read through, and directoryOf is the link's directory":
      (s) =>
        Effect.gen(function* () {
          const target = s.join(s.root, "base.jsonc");
          yield* s.plant(target, '"base"');
          const linked = s.join(s.nested, "linked.jsonc");
          yield* s.plantLink(linked, target);
          const bound = s.bind(linked);
          const found = Option.getOrThrow(yield* bound.read());
          expect(found).toEqual({ text: '"base"', path: linked });
          expect(yield* bound.directoryOf(found)).toBe(s.nested);
        }),

    "runFile: bound, the named path, its directory and given; unbound, the working directory's bunny.jsonc, the working directory and not given":
      (s) =>
        Effect.gen(function* () {
          const named = s.join(s.root, "api", "scripts.jsonc");
          expect(yield* s.bind(named).runFile()).toEqual({
            path: named,
            directory: s.join(s.root, "api"),
            given: true,
          });
          expect(yield* s.config.runFile()).toEqual({
            path: s.join(s.nested, PROJECT_CONFIG_FILE),
            directory: s.nested,
            given: false,
          });
          expect(yield* s.bind(named).directory()).toBe(s.nested);
        }),

    "bound: readHere, creatableHere and createHere act on the named path, a name that is not bunny.jsonc included; the working directory's bunny.jsonc is not read, and the listing shows no other name":
      (s) =>
        Effect.gen(function* () {
          const here = s.join(s.nested, PROJECT_CONFIG_FILE);
          yield* s.plant(here, '"here"');
          const named = s.join(s.nested, "scripts.jsonc");
          const bound = s.bind(named);
          expect(yield* bound.readHere()).toEqual(Option.none());
          yield* bound.creatableHere();
          expect(yield* s.listing(s.nested)).toEqual([PROJECT_CONFIG_FILE]);
          const made = yield* bound.createHere('"made"');
          expect(made).toEqual({ text: '"made"', path: named });
          expect(yield* bound.directoryOf(made)).toBe(s.nested);
          expect(yield* s.listing(s.nested)).toEqual([
            PROJECT_CONFIG_FILE,
            "scripts.jsonc",
          ]);
          expect(yield* bound.readHere()).toEqual(
            Option.some({ text: '"made"', path: named }),
          );
          expect(yield* s.textAt(here)).toBe('"here"');
        }),

    "bound: createHere makes the file exclusively by its name; something at the name is EEXIST; nothing is made where a link leads":
      (s) =>
        Effect.gen(function* () {
          const named = s.join(s.nested, "scripts.jsonc");
          yield* s.plant(named, '"theirs"');
          const expected = { path: named, operation: "write", code: "EEXIST" };
          expect(
            yield* Effect.flip(s.bind(named).creatableHere()),
          ).toMatchObject(expected);
          expect(
            yield* Effect.flip(s.bind(named).createHere('"ours"')),
          ).toMatchObject(expected);
          expect(yield* s.textAt(named)).toBe('"theirs"');
          const linked = s.join(s.nested, "linked.jsonc");
          yield* s.plantLink(linked, s.join(s.nested, "target.jsonc"));
          expect(
            yield* Effect.flip(s.bind(linked).createHere('"ours"')),
          ).toMatchObject({ path: linked, operation: "write", code: "EEXIST" });
          expect(yield* s.listing(s.nested)).not.toContain("target.jsonc");
        }),

    "bound: creatableHere in a directory that takes no file fails with the system's code and the named path":
      (s) =>
        Effect.gen(function* () {
          if (!s.refusalsHold) return;
          const directory = s.join(s.nested, "api");
          yield* s.plantDirectory(directory);
          const code = yield* s.refuseCreationIn(directory);
          const named = s.join(directory, "scripts.jsonc");
          const expected = { path: named, operation: "write", code };
          expect(
            yield* Effect.flip(s.bind(named).creatableHere()),
          ).toMatchObject(expected);
          expect(
            yield* Effect.flip(s.bind(named).createHere("ours")),
          ).toMatchObject(expected);
          expect(yield* s.listing(directory)).not.toContain("scripts.jsonc");
        }),

    "bound: a missing directory fails createHere with ENOENT and makes no directory":
      (s) =>
        Effect.gen(function* () {
          const named = s.join(s.nested, "missing", "scripts.jsonc");
          const expected = { path: named, operation: "write", code: "ENOENT" };
          expect(
            yield* Effect.flip(s.bind(named).creatableHere()),
          ).toMatchObject(expected);
          expect(
            yield* Effect.flip(s.bind(named).createHere("ours")),
          ).toMatchObject(expected);
          expect(yield* s.listing(s.nested)).not.toContain("missing");
        }),

    "a relative bound path is a defect, for runFile, read, readHere, creatableHere and createHere":
      (s) =>
        Effect.gen(function* () {
          const bound = s.bind("scripts.jsonc");
          const runs: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
            bound.runFile(),
            bound.read(),
            bound.readHere(),
            bound.creatableHere(),
            bound.createHere("text"),
          ];
          for (const run of runs) {
            const exit = yield* Effect.exit(run);
            expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
          }
          expect(yield* s.listing(s.nested)).toEqual([]);
        }),

    "unbound: read never fails with ProjectConfigNotAFile": (s) =>
      Effect.gen(function* () {
        const name = s.join(s.nested, PROJECT_CONFIG_FILE);
        expect(yield* s.config.read()).toEqual(Option.none());
        const directory = s.join(s.nested, "api");
        yield* s.plantDirectory(directory);
        yield* s.plantLink(name, directory);
        expect(yield* Effect.flip(s.config.read())).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: name,
          code: "EISDIR",
        });
        yield* s.remove(name);
        yield* s.plantDirectory(name);
        expect(yield* Effect.flip(s.config.read())).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: name,
          code: "EISDIR",
        });
      }),
  },
);

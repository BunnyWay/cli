import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PROJECT_CONFIG_FILE } from "@bunny.net/effect-kit";
import {
  type ProjectConfigSubject,
  projectConfigContract,
  runContract,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import { Effect, Either, Exit, Option, type Scope } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { liveProjectConfig } from "./project-config.ts";

const ME = process.getuid?.() ?? 0;

// Every case runs in a temporary directory. A `bunny.jsonc` in a directory above it would be found by the search and fail these cases loudly, as it should.
const onDisk: Effect.Effect<ProjectConfigSubject, never, Scope.Scope> =
  Effect.gen(function* () {
    const root = yield* temporaryDirectory("project-config");
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    return {
      config: liveProjectConfig({ cwd: () => nested }),
      root,
      nested,
      join,
      plant: (path, text) =>
        Effect.sync(() => {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, text);
        }),
      plantUnreadable: (path) =>
        Effect.sync(() => {
          mkdirSync(path, { recursive: true });
          return "EISDIR";
        }),
      remove: (path) => Effect.sync(() => rmSync(path)),
      refuseWrites: (path) =>
        Effect.sync(() => {
          chmodSync(path, 0o444);
          return "EACCES";
        }),
      textAt: (path) => Effect.sync(() => readFileSync(path, "utf8")),
      refusalsHold: ME !== 0,
    };
  });

runContract(projectConfigContract, { "on disk": onDisk });

/** A project with `app` in it and a `bunny.jsonc` above, which must never be reached past a nearer one. The search starts in `app`. */
const inProject = (plant: (file: string, root: string) => void) =>
  Effect.gen(function* () {
    const root = yield* temporaryDirectory("project-config-rows");
    const nested = join(root, "app");
    mkdirSync(nested);
    writeFileSync(join(root, PROJECT_CONFIG_FILE), '"above"');
    plant(join(nested, PROJECT_CONFIG_FILE), root);
    const config = liveProjectConfig({ cwd: () => nested });
    const found = yield* Effect.either(config.read());
    const here = yield* Effect.either(config.readHere());
    return { root, nested, found, here };
  });

const scoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  runEffect(Effect.scoped(Effect.orDie(effect)));

describe("liveProjectConfig: what is there and cannot be read", () => {
  const cases: ReadonlyArray<
    readonly [string, string, (file: string, root: string) => void]
  > = [
    ["a directory of that name", "EISDIR", (file) => mkdirSync(file)],
    [
      "a link that leads back to itself",
      "ELOOP",
      (file) => symlinkSync(file, file),
    ],
    [
      "a link that leads nowhere",
      "ENOENT",
      (file, root) => symlinkSync(join(root, "absent"), file),
    ],
    [
      "a link to a directory",
      "EISDIR",
      (file, root) => symlinkSync(root, file),
    ],
    [
      "a named pipe, which is never opened: opening it would wait for ever",
      "EINVAL",
      (file) => {
        const made = Bun.spawnSync(["mkfifo", file]);
        if (made.exitCode !== 0) throw new Error("mkfifo failed");
      },
    ],
    [
      "a file this user may not open",
      "EACCES",
      (file) => {
        writeFileSync(file, "{}");
        chmodSync(file, 0o000);
      },
    ],
  ];

  for (const [name, code, plant] of cases) {
    // Root opens what it may not: the permission row cannot fail there.
    test.skipIf(code === "EACCES" && ME === 0)(name, () =>
      scoped(
        Effect.gen(function* () {
          const { found, here, nested } = yield* inProject(plant);
          expect(
            Either.getOrThrowWith(Either.flip(found), String),
          ).toMatchObject({
            _tag: "ProjectFileUnavailable",
            // The file, never the directory it was looked for in.
            path: join(nested, PROJECT_CONFIG_FILE),
            operation: "read",
            code,
          });
          // The read of the working directory alone fails the same way: neither passes over what is there for the file above.
          expect(here).toEqual(found);
        }),
      ),
    );
  }

  test("a parent that may not be entered is a failure, not an absence", () =>
    scoped(
      Effect.gen(function* () {
        if (ME === 0) return;
        const root = yield* temporaryDirectory("project-config-closed");
        const closed = join(root, "closed");
        const nested = join(closed, "app");
        mkdirSync(nested, { recursive: true });
        chmodSync(closed, 0o000);
        const found = yield* Effect.either(
          liveProjectConfig({ cwd: () => nested }).read(),
        ).pipe(Effect.ensuring(Effect.sync(() => chmodSync(closed, 0o700))));
        expect(Either.getOrThrowWith(Either.flip(found), String)).toMatchObject(
          {
            _tag: "ProjectFileUnavailable",
            path: join(nested, PROJECT_CONFIG_FILE),
            code: "EACCES",
          },
        );
      }),
    ));

  test("readHere, in a directory with none: nothing, though the directory above has one, and nothing above is looked at", () =>
    scoped(
      Effect.gen(function* () {
        const { found, here, root } = yield* inProject(() => {});
        // Control: the search upward finds the one above.
        expect(found).toEqual(
          Either.right(
            Option.some({
              text: '"above"',
              path: join(root, PROJECT_CONFIG_FILE),
            }),
          ),
        );
        expect(here).toEqual(Either.right(Option.none()));
      }),
    ));

  test("readHere, through a link: the path is the link's, and a rewrite of what it handed out goes to what the link leads to", () =>
    scoped(
      Effect.gen(function* () {
        const root = yield* temporaryDirectory("project-config-here-link");
        const elsewhere = join(root, "elsewhere");
        const project = join(root, "project");
        mkdirSync(elsewhere);
        mkdirSync(project);
        writeFileSync(join(elsewhere, "real.jsonc"), "before");
        const path = join(project, PROJECT_CONFIG_FILE);
        symlinkSync(join(elsewhere, "real.jsonc"), path);
        const config = liveProjectConfig({ cwd: () => project });
        const here = Option.getOrThrow(yield* config.readHere());
        expect(here).toEqual({ text: "before", path });
        expect(yield* config.directoryOf(here)).toBe(project);
        yield* config.rewrite(here, (text) => Either.right(`${text}, after`));
        expect(readFileSync(join(elsewhere, "real.jsonc"), "utf8")).toBe(
          "before, after",
        );
        expect(lstatSync(path).isSymbolicLink()).toBe(true);
      }),
    ));

  test("the directory is where the name was found, never the link's target", () =>
    scoped(
      Effect.gen(function* () {
        const root = yield* temporaryDirectory("project-config-link");
        const elsewhere = join(root, "elsewhere");
        const project = join(root, "project");
        mkdirSync(elsewhere);
        mkdirSync(project);
        writeFileSync(join(elsewhere, "real.jsonc"), "{}");
        const path = join(project, PROJECT_CONFIG_FILE);
        symlinkSync(join(elsewhere, "real.jsonc"), path);
        const config = liveProjectConfig({ cwd: () => project });
        const found = yield* config.read();
        expect(found).toEqual(Option.some({ text: "{}", path }));
        // What is beside the file is beside the link, not beside what it leads to.
        expect(yield* config.directoryOf(Option.getOrThrow(found))).toBe(
          project,
        );
      }),
    ));
});

// Nothing is answered for the system here but, where a row says so, how many bytes one write takes.
describe("liveProjectConfig: rewrite, on the system's own files", () => {
  const keep = (text: string) => Either.right(text);
  /** A project whose `bunny.jsonc` is whatever `plant` makes it. */
  const project = (
    plant: (file: string, root: string) => void,
    host: Parameters<typeof liveProjectConfig>[0] = {},
  ) =>
    Effect.gen(function* () {
      const root = yield* temporaryDirectory("project-config-rewrite");
      const file = join(root, PROJECT_CONFIG_FILE);
      plant(file, root);
      const config = liveProjectConfig({ cwd: () => root, ...host });
      return { root, file, config };
    });
  const read = (config: ReturnType<typeof liveProjectConfig>) =>
    Effect.map(config.read(), Option.getOrThrow);
  const failed = <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect);

  test("through a link: what it leads to is rewritten, the link stays a link, and the mode and the other name of the file are kept", () =>
    scoped(
      Effect.gen(function* () {
        const { root, file, config } = yield* project((file, root) => {
          writeFileSync(join(root, "real.jsonc"), "before");
          chmodSync(join(root, "real.jsonc"), 0o640);
          linkSync(join(root, "real.jsonc"), join(root, "other-name.jsonc"));
          symlinkSync(join(root, "real.jsonc"), file);
        });
        const real = join(root, "real.jsonc");
        const before = statSync(real);
        yield* config.rewrite(yield* read(config), (text) =>
          keep(`${text}, then after`),
        );
        expect(readFileSync(real, "utf8")).toBe("before, then after");
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
        const after = statSync(real);
        expect(after.ino).toBe(before.ino);
        expect(after.mode).toBe(before.mode);
        expect(after.nlink).toBe(2);
        expect(readFileSync(join(root, "other-name.jsonc"), "utf8")).toBe(
          "before, then after",
        );
      }),
    ));

  // What has the name once it was read, and the code the rewrite then gives. The file is read first, then replaced.
  const replaced: ReadonlyArray<
    readonly [string, string, (file: string, root: string) => void]
  > = [
    ["a directory", "EISDIR", (file) => mkdirSync(file)],
    [
      "a link to a directory",
      "EISDIR",
      (file, root) => symlinkSync(root, file),
    ],
    [
      "a link that leads nowhere: nothing is made where it leads",
      "ENOENT",
      (file, root) => symlinkSync(join(root, "absent"), file),
    ],
    ["a link to itself", "ELOOP", (file) => symlinkSync(file, file)],
    [
      "a named pipe: refused at once, never waited on",
      "EINVAL",
      (file) => {
        const made = Bun.spawnSync(["mkfifo", file]);
        if (made.exitCode !== 0) throw new Error("mkfifo failed");
      },
    ],
    ["a link to a device", "EINVAL", (file) => symlinkSync("/dev/null", file)],
  ];
  for (const [name, code, replace] of replaced) {
    test(`the name now holds ${name}`, () =>
      scoped(
        Effect.gen(function* () {
          const { root, file, config } = yield* project((file) =>
            writeFileSync(file, "kept"),
          );
          const handed = yield* read(config);
          unlinkSync(file);
          replace(file, root);
          const called: string[] = [];
          const change = (text: string) => {
            called.push(text);
            return keep("written");
          };
          const expected = {
            _tag: "ProjectFileUnavailable",
            path: file,
            operation: "write",
            code,
          };
          expect(yield* failed(config.rewrite(handed, change))).toMatchObject(
            expected,
          );
          expect(yield* failed(config.writable(handed))).toMatchObject(
            expected,
          );
          expect(called).toEqual([]);
          expect(
            lstatSync(join(root, "absent"), { throwIfNoEntry: false }),
          ).toBeUndefined();
        }),
      ));
  }

  test("the name is pointed at another file while the text is being changed: the file that was read is the one written, and the other is untouched", () =>
    scoped(
      Effect.gen(function* () {
        const { root, file, config } = yield* project((file, root) => {
          writeFileSync(join(root, "first.jsonc"), "first");
          writeFileSync(join(root, "second.jsonc"), "second");
          symlinkSync(join(root, "first.jsonc"), file);
        });
        yield* config.rewrite(yield* read(config), (text) => {
          unlinkSync(file);
          symlinkSync(join(root, "second.jsonc"), file);
          return keep(`${text}, rewritten`);
        });
        expect(readFileSync(join(root, "first.jsonc"), "utf8")).toBe(
          "first, rewritten",
        );
        expect(readFileSync(join(root, "second.jsonc"), "utf8")).toBe("second");
      }),
    ));

  test("the file is replaced by another of the same name while the text is being changed: said as gone, and the replacement is untouched", () =>
    scoped(
      Effect.gen(function* () {
        const { root, file, config } = yield* project((file) =>
          writeFileSync(file, "old"),
        );
        const failure = yield* failed(
          config.rewrite(yield* read(config), (text) => {
            // As an editor saves: a new file, moved over the name.
            writeFileSync(join(root, "saved"), "the editor's");
            renameSync(join(root, "saved"), file);
            return keep(`${text}, rewritten`);
          }),
        );
        expect(failure).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: file,
          operation: "write",
          code: "ENOENT",
        });
        expect(readFileSync(file, "utf8")).toBe("the editor's");
      }),
    ));

  test("a system that takes one byte at a time is asked until it has taken them all", () =>
    scoped(
      Effect.gen(function* () {
        const calls: number[] = [];
        const { file, config } = yield* project(
          (file) => writeFileSync(file, "é€ short"),
          {
            write: (descriptor, bytes, offset, _length, position) => {
              calls.push(position);
              return writeSync(descriptor, bytes, offset, 1, position);
            },
          },
        );
        const text = "é€ and a longer text, written a byte at a time ü";
        yield* config.rewrite(yield* read(config), () => keep(text));
        expect(readFileSync(file, "utf8")).toBe(text);
        expect(calls.length).toBe(Buffer.byteLength(text, "utf8"));
        // Each call at the place the last one ended: never appended, never from the start again.
        expect(calls).toEqual(calls.map((_position, index) => index));
      }),
    ));

  test("a write the system cuts short: the failure has its code, and the file is at no moment shorter, whole up to where the new text departs from the old", () =>
    scoped(
      Effect.gen(function* () {
        const old = `{ "scripts": { "name": "a", "main": "dist/index.js" } }`;
        const inserted = `"id": 12345, `;
        const at = old.indexOf(`"name"`);
        const next = `${old.slice(0, at)}${inserted}${old.slice(at)}`;
        // The disk is full once the insertion is half written.
        const stopAfter = at + 6;
        const { file, config } = yield* project(
          (file) => writeFileSync(file, old),
          {
            write: (descriptor, bytes, offset, length, position) => {
              if (position >= stopAfter) {
                throw Object.assign(new Error("full"), { code: "ENOSPC" });
              }
              return writeSync(
                descriptor,
                bytes,
                offset,
                Math.min(length, stopAfter - position),
                position,
              );
            },
          },
        );
        const failure = yield* failed(
          config.rewrite(yield* read(config), () => keep(next)),
        );
        expect(failure).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: file,
          operation: "write",
          code: "ENOSPC",
        });
        const left = readFileSync(file, "utf8");
        expect(left.length).toBe(old.length);
        expect(left.slice(0, at)).toBe(old.slice(0, at));
        // From the insertion point, what was written is the new text's, and the rest is the old text.
        expect(left.slice(at, stopAfter)).toBe(next.slice(at, stopAfter));
        expect(left.slice(stopAfter)).toBe(old.slice(stopAfter));
      }),
    ));

  test("a write that fails with no code of the system's is a failure all the same, said as unknown, and never a defect", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* project(
          (file) => writeFileSync(file, "kept"),
          {
            write: () => {
              throw new Error("no code on this one");
            },
          },
        );
        expect(
          yield* failed(config.rewrite(yield* read(config), () => keep("x"))),
        ).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: file,
          operation: "write",
          code: "UNKNOWN",
        });
      }),
    ));

  test("a write that answers something that is not a count is a failure, not a file padded to length", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* project(
          (file) => writeFileSync(file, "kept"),
          { write: () => Number.NaN },
        );
        expect(
          yield* failed(config.rewrite(yield* read(config), () => keep("xy"))),
        ).toMatchObject({ operation: "write", code: "EIO" });
        expect(readFileSync(file, "utf8")).toBe("kept");
      }),
    ));

  test("a write that takes nothing is a failure, not a wait", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* project(
          (file) => writeFileSync(file, "kept"),
          { write: () => 0 },
        );
        expect(
          yield* failed(config.rewrite(yield* read(config), () => keep("x"))),
        ).toMatchObject({ operation: "write", code: "EIO" });
        expect(readFileSync(file, "utf8")).toBe("kept");
      }),
    ));

  test("a change that throws is its caller's defect, not a failure of the file, and the file is as it was", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* project((file) =>
          writeFileSync(file, "kept"),
        );
        const exit = yield* Effect.exit(
          config.rewrite(yield* read(config), () => {
            throw new Error("a defect of the caller");
          }),
        );
        expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
        expect(readFileSync(file, "utf8")).toBe("kept");
        // The file can be rewritten again.
        yield* config.rewrite(yield* read(config), () => keep("again"));
        expect(readFileSync(file, "utf8")).toBe("again");
      }),
    ));

  test.skipIf(ME === 0)(
    "a file that may be written and not read is not writable: a rewrite opens it for both",
    () =>
      scoped(
        Effect.gen(function* () {
          const { file, config } = yield* project((file) =>
            writeFileSync(file, "kept"),
          );
          const handed = yield* read(config);
          chmodSync(file, 0o200);
          const expected = { operation: "write", code: "EACCES" };
          expect(yield* failed(config.writable(handed))).toMatchObject(
            expected,
          );
          expect(
            yield* failed(config.rewrite(handed, () => keep("x"))),
          ).toMatchObject(expected);
        }),
      ),
  );

  test("the text is as the file stores it: a byte-order mark is handed to the change and written back", () =>
    scoped(
      Effect.gen(function* () {
        const mark = String.fromCodePoint(0xfeff);
        const { file, config } = yield* project((file) =>
          writeFileSync(file, `${mark}{}`),
        );
        const seen: string[] = [];
        yield* config.rewrite(yield* read(config), (text) => {
          seen.push(text);
          return keep(`${text} `);
        });
        expect(seen).toEqual([`${mark}{}`]);
        expect(readFileSync(file).subarray(0, 3)).toEqual(
          Buffer.from([0xef, 0xbb, 0xbf]),
        );
        expect(readFileSync(file, "utf8")).toBe(`${mark}{} `);
      }),
    ));
});

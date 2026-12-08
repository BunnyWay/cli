import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
} from "@bunny.net/effect-kit";
import {
  type ProjectConfigSubject,
  projectConfigContract,
  runContract,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import { Effect, Either, Exit, Option, type Scope } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { liveProjectConfig, type ProjectConfigHost } from "./project-config.ts";

const ME = process.getuid?.() ?? 0;

// Every case runs in a temporary directory. A `bunny.jsonc` in a directory above it would be found by the search and fail these cases loudly, as it should.
const onDisk: Effect.Effect<ProjectConfigSubject, never, Scope.Scope> =
  Effect.gen(function* () {
    const root = yield* temporaryDirectory("project-config");
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    const closed: string[] = [nested];
    // A case may have closed a directory to new files, or a file to reads: opened again, so that it can be removed.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const path of closed) {
          chmodSync(path, lstatSync(path).isDirectory() ? 0o755 : 0o644);
        }
      }),
    );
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
      listing: (directory) => Effect.sync(() => readdirSync(directory).sort()),
      refuseCreation: () =>
        Effect.sync(() => {
          chmodSync(nested, 0o555);
          return "EACCES";
        }),
      plantLink: (path, target) =>
        Effect.sync(() => {
          rmSync(path, { recursive: true, force: true });
          symlinkSync(target, path);
        }),
      bind: (path) => liveProjectConfig({ cwd: () => nested }, path),
      plantDirectory: (path) =>
        Effect.sync(() => {
          mkdirSync(path, { recursive: true });
          writeFileSync(join(path, "keep"), "");
        }),
      refuseReads: (path) =>
        Effect.sync(() => {
          chmodSync(path, 0o000);
          closed.push(path);
          return "EACCES";
        }),
      refuseCreationIn: (directory) =>
        Effect.sync(() => {
          chmodSync(directory, 0o555);
          closed.push(directory);
          return "EACCES";
        }),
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
          expect<unknown>(here).toEqual(found);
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

// Nothing is answered for the system here but, where a row says so, how many bytes one write takes and where the process is.
describe("liveProjectConfig: createHere and creatableHere, on the system's own files", () => {
  const directory = (host: Parameters<typeof liveProjectConfig>[0] = {}) =>
    Effect.gen(function* () {
      const root = yield* temporaryDirectory("project-config-create");
      const project = join(root, "project");
      mkdirSync(project);
      const file = join(project, PROJECT_CONFIG_FILE);
      const config = liveProjectConfig({ cwd: () => project, ...host });
      return { root, project, file, config };
    });
  const absent = (path: string) =>
    lstatSync(path, { throwIfNoEntry: false }) === undefined;

  // What has the name, and what must be as it was afterwards. Each is `EEXIST`: the one exclusive opening answers it, and nothing is made where a link leads.
  const taken: ReadonlyArray<
    readonly [
      string,
      (file: string, root: string) => void,
      (file: string, root: string) => void,
    ]
  > = [
    [
      "a file",
      (file) => writeFileSync(file, "theirs"),
      (file) => expect(readFileSync(file, "utf8")).toBe("theirs"),
    ],
    [
      "a directory",
      (file) => mkdirSync(file),
      (file) => expect(readdirSync(file)).toEqual([]),
    ],
    [
      "a link that leads nowhere: nothing is made where it leads",
      (file, root) => symlinkSync(join(root, "absent"), file),
      (file, root) => {
        expect(absent(join(root, "absent"))).toBe(true);
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
      },
    ],
    [
      "a link to a file: what it leads to is not written",
      (file, root) => {
        writeFileSync(join(root, "real.jsonc"), "theirs");
        symlinkSync(join(root, "real.jsonc"), file);
      },
      (file, root) => {
        expect(readFileSync(join(root, "real.jsonc"), "utf8")).toBe("theirs");
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
      },
    ],
    [
      "a link to a directory: nothing is made in it",
      (file, root) => {
        mkdirSync(join(root, "elsewhere"));
        symlinkSync(join(root, "elsewhere"), file);
      },
      (file, root) => {
        expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
      },
    ],
    [
      "a link to itself",
      (file) => symlinkSync(file, file),
      (file) => expect(lstatSync(file).isSymbolicLink()).toBe(true),
    ],
  ];
  for (const [name, plant, kept] of taken) {
    test(`the name holds ${name}: EEXIST, from createHere and from creatableHere`, () =>
      scoped(
        Effect.gen(function* () {
          const { root, project, file, config } = yield* directory();
          plant(file, root);
          const expected = {
            _tag: "ProjectFileUnavailable",
            path: file,
            operation: "write",
            code: "EEXIST",
          };
          expect(yield* Effect.flip(config.createHere("ours"))).toMatchObject(
            expected,
          );
          expect(yield* Effect.flip(config.creatableHere())).toMatchObject(
            expected,
          );
          kept(file, root);
          expect(readdirSync(project)).toEqual([PROJECT_CONFIG_FILE]);
        }),
      ));
  }

  // The umask is the process's: set for the row and put back, and nothing else runs meanwhile, since the row yields to nothing between the two.
  test.each([
    [0o022, 0o644],
    [0o077, 0o600],
    [0o002, 0o664],
  ])("the mode of the new file is 0o666 under the umask: under %o it is %o", (mask, mode) =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* directory();
        const before = process.umask(mask);
        try {
          Effect.runSync(config.createHere("{}"));
        } finally {
          process.umask(before);
        }
        expect(statSync(file).mode & 0o777).toBe(mode);
      }),
    ));

  test("the text is written whole, as UTF-8, and a byte-order mark is written as it is handed in", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* directory();
        const mark = String.fromCodePoint(0xfeff);
        const made = yield* config.createHere(`${mark}é€ü`);
        expect(made).toEqual({ text: `${mark}é€ü`, path: file });
        expect(readFileSync(file)).toEqual(Buffer.from(`${mark}é€ü`, "utf8"));
      }),
    ));

  test("an empty text makes an empty file", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* directory();
        yield* config.createHere("");
        expect(readFileSync(file, "utf8")).toBe("");
      }),
    ));

  test("a system that takes one byte at a time is asked until it has taken them all, each write at the place the last one ended", () =>
    scoped(
      Effect.gen(function* () {
        const calls: number[] = [];
        const { file, config } = yield* directory({
          write: (descriptor, bytes, offset, _length, position) => {
            calls.push(position);
            return writeSync(descriptor, bytes, offset, 1, position);
          },
        });
        const text = "é€ a new file, written a byte at a time ü";
        yield* config.createHere(text);
        expect(readFileSync(file, "utf8")).toBe(text);
        expect(calls).toEqual(
          Array.from({ length: Buffer.byteLength(text) }, (_, index) => index),
        );
      }),
    ));

  test("a write the system cuts short: the failure has its code, the file is left with the bytes that were taken, and it is the service's to read next", () =>
    scoped(
      Effect.gen(function* () {
        const text = `{ "scripts": { "id": 12345 } }`;
        const stopAfter = 9;
        const { project, file, config } = yield* directory({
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
        });
        expect(yield* Effect.flip(config.createHere(text))).toMatchObject({
          _tag: "ProjectFileUnavailable",
          path: file,
          operation: "write",
          code: "ENOSPC",
        });
        // Not removed: the name is there, with what was written of it.
        expect(readdirSync(project)).toEqual([PROJECT_CONFIG_FILE]);
        expect(readFileSync(file, "utf8")).toBe(text.slice(0, stopAfter));
        expect(yield* config.readHere()).toEqual(
          Option.some({ text: text.slice(0, stopAfter), path: file }),
        );
        // And it is not made a second time over what is left.
        expect(yield* Effect.flip(config.createHere(text))).toMatchObject({
          code: "EEXIST",
        });
      }),
    ));

  test("the descriptor the file is made through is closed when createHere ends, after a write that is made and after one the system refuses", () =>
    scoped(
      Effect.gen(function* () {
        for (const refuse of [false, true]) {
          const seen: number[] = [];
          const open: boolean[] = [];
          const { config } = yield* directory({
            write: (descriptor, bytes, offset, length, position) => {
              seen.push(descriptor);
              // The control: while the text is being written the descriptor is a file's.
              open.push(fstatSync(descriptor).isFile());
              if (refuse) {
                throw Object.assign(new Error("full"), { code: "ENOSPC" });
              }
              return writeSync(descriptor, bytes, offset, length, position);
            },
          });
          // Run and looked at in one turn: nothing else of this process opens a file between the two and is handed the same number.
          const exit = Effect.runSyncExit(config.createHere("made"));
          const [descriptor] = seen;
          if (descriptor === undefined) throw new Error("nothing was written");
          expect(() => fstatSync(descriptor)).toThrow(
            expect.objectContaining({ code: "EBADF" }),
          );
          expect([refuse, Exit.isSuccess(exit)]).toEqual([refuse, !refuse]);
          expect(open).toEqual([true]);
        }
      }),
    ));

  test("a write that takes nothing at all leaves an empty file, and is a failure, not a wait", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* directory({ write: () => 0 });
        expect(yield* Effect.flip(config.createHere("x"))).toMatchObject({
          operation: "write",
          code: "EIO",
        });
        expect(readFileSync(file, "utf8")).toBe("");
      }),
    ));

  // `process.cwd()` throws when the directory the process is in was removed: the host's `cwd` stands in for it here, since the test process cannot be moved into a directory and have it removed without moving every other test.
  test("a working directory that is gone is a failure with the system's code, from both, and never a defect", () =>
    scoped(
      Effect.gen(function* () {
        const config = liveProjectConfig({
          cwd: () => {
            throw Object.assign(new Error("gone"), { code: "ENOENT" });
          },
        });
        const expected = {
          _tag: "ProjectFileUnavailable",
          path: PROJECT_CONFIG_FILE,
          operation: "write",
          code: "ENOENT",
        };
        expect(yield* Effect.flip(config.createHere("x"))).toMatchObject(
          expected,
        );
        expect(yield* Effect.flip(config.creatableHere())).toMatchObject(
          expected,
        );
      }),
    ));

  test("a working directory that was removed while the process holds its path: ENOENT from both, and nothing is made", () =>
    scoped(
      Effect.gen(function* () {
        const { project, file, config } = yield* directory();
        rmSync(project, { recursive: true });
        const expected = { path: file, operation: "write", code: "ENOENT" };
        expect(yield* Effect.flip(config.creatableHere())).toMatchObject(
          expected,
        );
        expect(yield* Effect.flip(config.createHere("x"))).toMatchObject(
          expected,
        );
        expect(absent(project)).toBe(true);
      }),
    ));

  test.skipIf(ME === 0)(
    "a directory the process may enter and not write: creatableHere says so before anything is tried, with the code createHere then gives",
    () =>
      scoped(
        Effect.gen(function* () {
          const { project, file, config } = yield* directory();
          chmodSync(project, 0o555);
          const asked = yield* Effect.flip(config.creatableHere());
          const tried = yield* Effect.flip(config.createHere("x"));
          chmodSync(project, 0o755);
          expect(asked).toMatchObject({
            path: file,
            operation: "write",
            code: "EACCES",
          });
          expect(tried).toEqual(asked);
          expect(readdirSync(project)).toEqual([]);
        }),
      ),
  );

  test("what createHere answered can be rewritten, and the file keeps the mode it was made with", () =>
    scoped(
      Effect.gen(function* () {
        const { file, config } = yield* directory();
        const made = yield* config.createHere("made");
        const mode = statSync(file).mode;
        yield* config.rewrite(made, (text) =>
          Either.right(`${text}, then more`),
        );
        expect(readFileSync(file, "utf8")).toBe("made, then more");
        expect(statSync(file).mode).toBe(mode);
      }),
    ));
});

describe("liveProjectConfig: readPlainIn and readAbove, on the system's own files", () => {
  /** A project directory with its `bunny.jsonc`, and the service on it with the host's seams handed in. */
  const plainProject = (
    host: Partial<ProjectConfigHost> = {},
    text = '{ "scripts": {} }',
  ) =>
    Effect.gen(function* () {
      const project = yield* temporaryDirectory("project-config-plain");
      const file = join(project, PROJECT_CONFIG_FILE);
      writeFileSync(file, text);
      return {
        project,
        file,
        config: liveProjectConfig({ cwd: () => project, ...host }),
      };
    });

  /** Whether a descriptor is closed: the system no longer knows it. */
  const closed = (descriptor: number): boolean => {
    try {
      fstatSync(descriptor);
      return false;
    } catch (cause) {
      return (
        typeof cause === "object" &&
        cause !== null &&
        "code" in cause &&
        cause.code === "EBADF"
      );
    }
  };

  test("a link put at the name between the look and the open: refused as a link, from the open's own refusal, and the file it leads to is not read", () =>
    scoped(
      Effect.gen(function* () {
        let swapped = false;
        const opened: string[] = [];
        const { project, file, config } = yield* plainProject({
          open: (path, flags, mode) => {
            if (!swapped && path.endsWith(PROJECT_CONFIG_FILE)) {
              swapped = true;
              const target = join(dirname(path), "theirs.jsonc");
              writeFileSync(target, '{ "scripts": { "id": 1 } }');
              unlinkSync(path);
              symlinkSync(target, path);
            }
            opened.push(path);
            return openSync(path, flags, mode);
          },
        });
        expect(yield* Effect.flip(config.readPlainIn(project))).toMatchObject({
          _tag: "ProjectFileNotPlain",
          path: file,
          why: "link",
        });
        // The control: the open was reached, so the refusal is the open's, not the look's.
        expect(opened).toEqual([file]);
      }),
    ));

  test("a named pipe put at the name between the look and the open: refused as not a file, without waiting (in a process of its own, under a timer)", async () => {
    const project = mkdtempSync(join(tmpdir(), "bunny-project-config-fifo-"));
    try {
      writeFileSync(join(project, PROJECT_CONFIG_FILE), "{}");
      const probe = `
        import { openSync, unlinkSync } from "node:fs";
        import { Effect } from "effect";
        import { liveProjectConfig } from ${JSON.stringify(join(import.meta.dir, "project-config.ts"))};
        let swapped = false;
        const config = liveProjectConfig({
          cwd: () => ${JSON.stringify(project)},
          open: (path, flags, mode) => {
            if (!swapped) {
              swapped = true;
              unlinkSync(path);
              if (Bun.spawnSync(["mkfifo", path]).exitCode !== 0) throw new Error("mkfifo");
            }
            return openSync(path, flags, mode);
          },
        });
        const failure = await Effect.runPromise(Effect.flip(config.readPlainIn(${JSON.stringify(project)})));
        console.log(JSON.stringify({ tag: failure._tag, code: failure.code }));
      `;
      const child = Bun.spawn([process.execPath, "--no-install", "-e", probe], {
        cwd: import.meta.dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => child.kill(), 10_000);
      const code = await child.exited;
      clearTimeout(timer);
      expect([code, await new Response(child.stderr).text()]).toEqual([0, ""]);
      expect(JSON.parse(await new Response(child.stdout).text())).toEqual({
        tag: "ProjectFileUnavailable",
        code: "EINVAL",
      });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  test("a file that grows past the bound after it was asked how long it is: refused, at most one byte more than the bound read", () =>
    scoped(
      Effect.gen(function* () {
        const asked: number[] = [];
        let grown = false;
        const { project, file, config } = yield* plainProject({
          read: (descriptor, bytes, offset, length, position) => {
            if (!grown) {
              grown = true;
              appendFileSync(file, "x".repeat(PROJECT_CONFIG_READ_LIMIT));
            }
            asked.push(length);
            return readSync(descriptor, bytes, offset, length, position);
          },
        });
        expect(yield* Effect.flip(config.readPlainIn(project))).toMatchObject({
          _tag: "ProjectFileNotPlain",
          why: "too-long",
        });
        expect(asked[0]).toBe(PROJECT_CONFIG_READ_LIMIT + 1);
      }),
    ));

  test("the descriptor is closed on each refusal: the fstat's, the bound's, a failed read's, and after a read that is made", () =>
    scoped(
      Effect.gen(function* () {
        const cases: ReadonlyArray<
          readonly [string, Partial<ProjectConfigHost>, string, unknown]
        > = [
          [
            "what was opened is a directory",
            {
              open: (path, _flags, mode) =>
                openSync(dirname(path), constants.O_RDONLY, mode),
            },
            '{ "scripts": {} }',
            { _tag: "ProjectFileUnavailable", code: "EISDIR" },
          ],
          [
            "the bound",
            {},
            "x".repeat(PROJECT_CONFIG_READ_LIMIT + 1),
            { _tag: "ProjectFileNotPlain", why: "too-long" },
          ],
          [
            "a read the system refuses",
            {
              read: () => {
                throw Object.assign(new Error("io"), { code: "EIO" });
              },
            },
            '{ "scripts": {} }',
            { _tag: "ProjectFileUnavailable", code: "EIO" },
          ],
          ["a read that is made", {}, '{ "scripts": {} }', "read"],
        ];
        for (const [name, seams, text, expected] of cases) {
          const descriptors: number[] = [];
          const { project, config } = yield* plainProject(
            {
              ...seams,
              open: (path, flags, mode) => {
                const descriptor = (seams.open ?? openSync)(path, flags, mode);
                descriptors.push(descriptor);
                return descriptor;
              },
            },
            text,
          );
          // Run and looked at in one turn: nothing else of this process opens a file between the two and is handed the same number.
          const exit = Effect.runSyncExit(
            Effect.either(config.readPlainIn(project)),
          );
          const [descriptor] = descriptors;
          if (descriptor === undefined)
            throw new Error(`${name}: nothing was opened`);
          expect([name, closed(descriptor)]).toEqual([name, true]);
          if (!Exit.isSuccess(exit)) throw new Error(`${name}: a defect`);
          const answer = exit.value;
          expect([
            name,
            Either.isRight(answer) ? "read" : answer.left,
          ]).toMatchObject([name, expected]);
        }
      }),
    ));

  test("readAbove reads nothing above: a named pipe is answered by its name without waiting (in a process of its own, under a timer)", async () => {
    const root = mkdtempSync(join(tmpdir(), "bunny-project-config-above-"));
    try {
      const project = join(root, "project");
      mkdirSync(project);
      const above = join(root, PROJECT_CONFIG_FILE);
      if (Bun.spawnSync(["mkfifo", above]).exitCode !== 0) {
        throw new Error("mkfifo failed");
      }
      const probe = `
        import { Effect, Option } from "effect";
        import { liveProjectConfig } from ${JSON.stringify(join(import.meta.dir, "project-config.ts"))};
        const found = await Effect.runPromise(liveProjectConfig().readAbove(${JSON.stringify(project)}));
        console.log(JSON.stringify(Option.getOrNull(found)));
      `;
      const child = Bun.spawn([process.execPath, "--no-install", "-e", probe], {
        cwd: import.meta.dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => child.kill(), 10_000);
      const code = await child.exited;
      clearTimeout(timer);
      expect([code, await new Response(child.stderr).text()]).toEqual([0, ""]);
      expect(JSON.parse(await new Response(child.stdout).text())).toBe(above);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Root reads and enters what it may not: these two rows cannot fail there.
  test.skipIf(ME === 0)(
    "readAbove: a file nobody may read above is answered by its name",
    () =>
      scoped(
        Effect.gen(function* () {
          const root = yield* temporaryDirectory("project-config-above");
          const project = join(root, "project");
          mkdirSync(project);
          const above = join(root, PROJECT_CONFIG_FILE);
          writeFileSync(above, "{}");
          chmodSync(above, 0o000);
          expect(yield* liveProjectConfig().readAbove(project)).toEqual(
            Option.some(above),
          );
        }),
      ),
  );

  test.skipIf(ME === 0)(
    "readAbove: a directory on the way that may not be entered ends the search with none, though a file is further up",
    () =>
      scoped(
        Effect.gen(function* () {
          const root = yield* temporaryDirectory("project-config-above");
          const closedDirectory = join(root, "closed");
          const project = join(closedDirectory, "project");
          mkdirSync(project, { recursive: true });
          writeFileSync(join(root, PROJECT_CONFIG_FILE), "{}");
          chmodSync(closedDirectory, 0o000);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => chmodSync(closedDirectory, 0o755)),
          );
          expect(yield* liveProjectConfig().readAbove(project)).toEqual(
            Option.none(),
          );
          // The control: entered again, the one above is found.
          chmodSync(closedDirectory, 0o755);
          expect(yield* liveProjectConfig().readAbove(project)).toEqual(
            Option.some(join(root, PROJECT_CONFIG_FILE)),
          );
        }),
      ),
  );
});

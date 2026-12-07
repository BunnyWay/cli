import { describe, expect } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ProjectFileNotPlain,
  ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Exit, Option } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { liveProjectDirectory } from "./project-directory.ts";

/**
 * What the contract cannot hold, since an in-memory tree has no
 * permissions: the system's refusals on a real file system. Every
 * operation fails typed, with the system's code, and none dies.
 */

// Permissions do not bind root, so there is nothing to refuse there.
const asRoot = process.getuid?.() === 0;

const project = Effect.gen(function* () {
  const root = yield* temporaryDirectory("project-directory-refusals");
  const state = join(root, ".bunny");
  // Whatever a case locks is unlocked again before the directory is removed.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const path of [state, join(state, "script.json")]) {
        try {
          chmodSync(path, 0o700);
        } catch {
          // Not there, or a link: nothing to unlock.
        }
      }
    }),
  );
  return { root, state, files: liveProjectDirectory(() => root) };
});

const failed = (operation: string, code: string, path: string) => ({
  _tag: "ProjectFileUnavailable",
  operation,
  code,
  path,
});

describe.skipIf(asRoot)("liveProjectDirectory: what the system refuses", () => {
  effectTest(
    "a file that may not be read or written: read and write fail with EACCES, and nothing dies",
    () =>
      Effect.gen(function* () {
        const { root, state, files } = yield* project;
        const path = join(state, "script.json");
        mkdirSync(state);
        writeFileSync(path, '{"id":7}');
        chmodSync(path, 0o000);
        expect(
          yield* Effect.flip(files.read(root, "script.json")),
        ).toMatchObject(failed("read", "EACCES", path));
        expect(
          yield* Effect.flip(files.write(root, "script.json", "new")),
        ).toMatchObject(failed("write", "EACCES", path));
        // The whole failure, as the in-memory service's `refusals.read` stands for it.
        expect(
          yield* Effect.flip(files.readPlain(root, "script.json")),
        ).toEqual(
          new ProjectFileUnavailable({
            path,
            operation: "read",
            code: "EACCES",
          }),
        );
      }),
  );

  effectTest(
    "a directory that may not be written in: remove fails with the system's code, and the file stays",
    () =>
      Effect.gen(function* () {
        const { root, state, files } = yield* project;
        const path = join(state, "script.json");
        mkdirSync(state);
        writeFileSync(path, '{"id":7}');
        chmodSync(state, 0o500);
        expect(
          yield* Effect.flip(files.remove(root, "script.json")),
        ).toMatchObject(failed("remove", "EACCES", path));
        expect(yield* files.readPlain(root, "script.json")).toEqual(
          Option.some('{"id":7}'),
        );
      }),
  );

  effectTest(
    "a state directory that may not be entered: read, write and remove each fail with EACCES, a failure and not an absence",
    () =>
      Effect.gen(function* () {
        const { root, state, files } = yield* project;
        const path = join(state, "script.json");
        mkdirSync(state);
        writeFileSync(path, '{"id":7}');
        chmodSync(state, 0o000);
        expect(
          yield* Effect.flip(files.read(root, "script.json")),
        ).toMatchObject(failed("read", "EACCES", path));
        expect(
          yield* Effect.flip(files.write(root, "script.json", "new")),
        ).toMatchObject(failed("write", "EACCES", path));
        expect(
          yield* Effect.flip(files.remove(root, "script.json")),
        ).toMatchObject(failed("remove", "EACCES", path));
      }),
  );
});

describe("liveProjectDirectory: links that lead nowhere, and bugs", () => {
  effectTest(
    "a state directory, or a file, that is a link to itself: write and read fail with ELOOP, and readPlain and remove refuse the link",
    () =>
      Effect.gen(function* () {
        const looped = yield* project;
        symlinkSync(looped.state, looped.state);
        const path = join(looped.state, "script.json");
        expect(
          yield* Effect.flip(
            looped.files.write(looped.root, "script.json", "x"),
          ),
        ).toMatchObject(failed("write", "ELOOP", path));
        // A removal does not follow the link to find that out: it refuses the link as one.
        const stateIsLink = new ProjectFileNotPlain({
          path,
          why: "directory-link",
        });
        expect(
          yield* Effect.flip(looped.files.remove(looped.root, "script.json")),
        ).toEqual(stateIsLink);
        expect(
          yield* Effect.flip(
            looped.files.readPlain(looped.root, "script.json"),
          ),
        ).toEqual(stateIsLink);

        const file = yield* project;
        mkdirSync(file.state);
        const link = join(file.state, "script.json");
        symlinkSync(link, link);
        expect(
          yield* Effect.flip(file.files.write(file.root, "script.json", "x")),
        ).toMatchObject(failed("write", "ELOOP", link));
        expect(
          yield* Effect.flip(file.files.read(file.root, "script.json")),
        ).toMatchObject(failed("read", "ELOOP", link));
        const fileIsLink = new ProjectFileNotPlain({ path: link, why: "link" });
        expect(
          yield* Effect.flip(file.files.readPlain(file.root, "script.json")),
        ).toEqual(fileIsLink);
        expect(
          yield* Effect.flip(file.files.remove(file.root, "script.json")),
        ).toEqual(fileIsLink);
      }),
  );

  effectTest(
    "a pipe where the file should be: readPlain refuses it without waiting for a writer, and remove refuses it",
    () =>
      Effect.gen(function* () {
        const { root, state, files } = yield* project;
        mkdirSync(state);
        const path = join(state, "script.json");
        expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
        // In a child with a timer: a read that waited for a writer would hang this process for good.
        const probe = `
          import { Effect } from "effect";
          import { liveProjectDirectory } from ${JSON.stringify(join(import.meta.dir, "project-directory.ts"))};
          const exit = await Effect.runPromiseExit(
            liveProjectDirectory(() => ${JSON.stringify(root)}).readPlain(${JSON.stringify(root)}, "script.json"),
          );
          console.log(JSON.stringify(exit));
        `;
        const child = Bun.spawn(
          [process.execPath, "--no-install", "-e", probe],
          {
            cwd: import.meta.dir,
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const timer = setTimeout(() => child.kill(), 10_000);
        const printed = yield* Effect.promise(() =>
          new Response(child.stdout).text(),
        );
        yield* Effect.promise(() => child.exited);
        clearTimeout(timer);
        expect(child.signalCode).toBeNull();
        expect(printed).toContain('"why":"not-file"');
        expect(yield* Effect.flip(files.remove(root, "script.json"))).toEqual(
          new ProjectFileNotPlain({ path, why: "not-file" }),
        );
      }),
  );

  effectTest(
    "a misuse the runtime refuses is a bug, not a refusal of the system's: it dies",
    () =>
      Effect.gen(function* () {
        const { root, files } = yield* project;
        const exit = yield* Effect.exit(
          files.write(root, "script.json", undefined as never),
        );
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      }),
  );
});

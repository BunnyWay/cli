import { describe, expect } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest, memoryProcessRunner } from "@bunny.net/effect-kit/testing";
import { Effect, Exit, Option } from "effect";
import { fetchedProject, type PackageManager } from "../domain/scaffold.ts";
import { customTemplate, defaultTemplate } from "../domain/template.ts";
import { fsProjectFiles } from "./fs-project-files.ts";
import { gitTemplateSource } from "./git-template-source.ts";
import {
  lockfileManager,
  probingPackageManagers,
  userAgentManager,
} from "./probing-package-managers.ts";

const temporary = Effect.acquireRelease(
  Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "adapters-")))),
  (directory) =>
    Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
);

const probes = (installed: ReadonlyArray<PackageManager>) =>
  memoryProcessRunner(([executable]) =>
    installed.some((manager) => manager === executable)
      ? { exitCode: 0, stderr: "" }
      : undefined,
  );

describe("probingPackageManagers: the order", () => {
  effectTest(
    "the manager that started the CLI comes first, then the lockfile's, then the first found",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporary;
        writeFileSync(join(directory, "pnpm-lock.yaml"), "");
        const all = probes(["bun", "pnpm", "yarn", "npm"]);
        expect(
          yield* probingPackageManagers(
            all.runner,
            "yarn/4.1.0 npm/? node/v22",
          ).choose(directory),
        ).toEqual(
          Option.some({ manager: "yarn", lockfile: Option.some("pnpm") }),
        );
        expect(all.started()).toEqual([
          { command: ["yarn", "--version"], cwd: undefined },
        ]);

        const noAgent = probes(["bun", "pnpm", "yarn", "npm"]);
        expect(
          yield* probingPackageManagers(noAgent.runner, undefined).choose(
            directory,
          ),
        ).toEqual(Option.some({ manager: "pnpm", lockfile: Option.none() }));

        // Neither the caller's nor the lockfile's is installed: the first found, bun before the others.
        const others = probes(["npm", "bun"]);
        expect(
          yield* probingPackageManagers(others.runner, "yarn/4.1.0").choose(
            directory,
          ),
        ).toEqual(
          Option.some({ manager: "bun", lockfile: Option.some("pnpm") }),
        );
        expect(others.started().map((run) => run.command.join(" "))).toEqual([
          "yarn --version",
          "pnpm --version",
          "bun --version",
        ]);
      }),
  );

  effectTest(
    "every probe runs in the caller's directory, never in the project, and a probe that exits non-zero is not installed",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporary;
        const runner = memoryProcessRunner(([executable]) =>
          executable === "bun"
            ? { exitCode: 1, stderr: "broken" }
            : executable === "npm"
              ? { exitCode: 0, stderr: "" }
              : undefined,
        );
        expect(
          yield* probingPackageManagers(runner.runner, undefined).choose(
            directory,
          ),
        ).toEqual(Option.some({ manager: "npm", lockfile: Option.none() }));
        expect(runner.started()).toEqual(
          ["bun", "pnpm", "yarn", "npm"].map((manager) => ({
            command: [manager, "--version"],
            cwd: undefined,
          })),
        );
      }),
  );

  effectTest("bun's lockfile wins when a template ships two", () =>
    Effect.gen(function* () {
      const directory = yield* temporary;
      writeFileSync(join(directory, "package-lock.json"), "");
      expect(lockfileManager(directory)).toEqual(Option.some("npm"));
      writeFileSync(join(directory, "bun.lock"), "");
      expect(lockfileManager(directory)).toEqual(Option.some("bun"));
    }),
  );

  effectTest("the user agent names a manager by its first word", () =>
    Effect.sync(() => {
      expect(userAgentManager("pnpm/9.0.0 npm/? node/v22")).toEqual(
        Option.some("pnpm"),
      );
      expect(userAgentManager("Bun/1.4.4")).toEqual(Option.some("bun"));
      for (const none of [undefined, "", "deno/2", "npx"]) {
        expect(userAgentManager(none)).toEqual(Option.none());
      }
    }),
  );
});

describe("gitTemplateSource: what git is asked", () => {
  effectTest(
    "one clone of the newest commit, the repository after `--`, into the directory given",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* temporary;
        const directory = join(sandbox, "my-script");
        const git = memoryProcessRunner(() => ({ exitCode: 0, stderr: "" }));
        const template = customTemplate("--upload-pack=evil", "standalone");
        const project = yield* gitTemplateSource(git.runner).fetch(
          template,
          directory,
        );
        expect(project.directory).toBe(directory);
        expect(git.started()).toEqual([
          {
            command: [
              "git",
              "clone",
              "--depth",
              "1",
              "--",
              "--upload-pack=evil",
              directory,
            ],
            cwd: undefined,
          },
        ]);
      }),
  );

  effectTest(
    "git's words are the failure's, trimmed; a directory already there starts no git; no git is ProcessNotStarted",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* temporary;
        const template = customTemplate("example-org/tpl", "standalone");
        const failing = memoryProcessRunner(() => ({
          exitCode: 128,
          stderr:
            "\nfatal: unable to access 'https://example.com/tpl.git?token=CANARY-do-not-print': not found\n",
        }));
        expect(
          yield* Effect.flip(
            gitTemplateSource(failing.runner).fetch(
              template,
              join(sandbox, "free"),
            ),
          ),
        ).toMatchObject({
          _tag: "TemplateFetchFailed",
          // Trimmed, and a URL's query, where a token may be, redacted: to the next space, as the kit cuts it.
          words:
            "fatal: unable to access 'https://example.com/tpl.git?[redacted] not found",
        });

        const unused = memoryProcessRunner(() => ({ exitCode: 0, stderr: "" }));
        expect(
          yield* Effect.flip(
            gitTemplateSource(unused.runner).fetch(template, sandbox),
          ),
        ).toMatchObject({ _tag: "DirectoryExists", directory: sandbox });
        expect(unused.started()).toEqual([]);

        expect(
          yield* Effect.flip(
            gitTemplateSource(memoryProcessRunner().runner).fetch(
              template,
              join(sandbox, "free"),
            ),
          ),
        ).toMatchObject({ _tag: "ProcessNotStarted", executable: "git" });
      }),
  );
});

/**
 * What the contract cannot hold, since an in-memory tree has no
 * permissions and no FIFO: `filesBelow` on a real disk passes over what it
 * cannot list or read, and never fails. A FIFO at each name is
 * passed over by its look before the open, so nothing waits on one.
 */
describe.skipIf(process.getuid?.() === 0)(
  "fsProjectFiles.filesBelow: a hostile tree on disk",
  () => {
    const fifo = (path: string) => {
      if (Bun.spawnSync(["mkfifo", path]).exitCode !== 0) {
        throw new Error("mkfifo failed");
      }
    };
    effectTest(
      "a directory that cannot be listed and a FIFO at each name are passed over; the plain file beside them is found",
      () =>
        Effect.gen(function* () {
          const root = join(yield* temporary, "project");
          const locked = join(root, "locked");
          // Unlocked again before the sandbox is removed.
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => chmodSync(locked, 0o700)),
          );
          mkdirSync(locked, { recursive: true });
          writeFileSync(join(locked, "bunny.jsonc"), "{}");
          chmodSync(locked, 0o000);
          mkdirSync(join(root, "x"), { recursive: true });
          fifo(join(root, "x", "bunny.jsonc"));
          mkdirSync(join(root, "y", ".bunny"), { recursive: true });
          fifo(join(root, "y", ".bunny", "script.json"));
          mkdirSync(join(root, "ok"), { recursive: true });
          writeFileSync(join(root, "ok", "bunny.jsonc"), "{}");
          const walk = yield* fsProjectFiles.filesBelow(
            fetchedProject(root, defaultTemplate("standalone")),
            (file) => Option.some([file.kind, file.path, file.text]),
          );
          expect(walk).toEqual({
            found: [["config", join(root, "ok", "bunny.jsonc"), "{}"]],
            cut: false,
          });
        }),
    );

    // Ctrl-C's handler is JavaScript: it runs only when the walk gives the event loop a turn. The abort is queued as the handler would be, behind the walk's own work.
    effectTest(
      "an interrupt sent while a file is judged ends the walk before the next directory",
      () =>
        Effect.gen(function* () {
          const root = join(yield* temporary, "project");
          for (const name of ["a", "b", "c"]) {
            mkdirSync(join(root, name), { recursive: true });
            writeFileSync(join(root, name, "bunny.jsonc"), "{}");
          }
          const interrupt = new AbortController();
          const judged: string[] = [];
          const exit = yield* Effect.promise(() =>
            Effect.runPromiseExit(
              fsProjectFiles.filesBelow(
                fetchedProject(root, defaultTemplate("standalone")),
                (file) => {
                  judged.push(file.path);
                  setImmediate(() => interrupt.abort());
                  return Option.some(file.path);
                },
              ),
              { signal: interrupt.signal },
            ),
          );
          expect(Exit.isInterrupted(exit)).toBe(true);
          expect(judged).toEqual([join(root, "a", "bunny.jsonc")]);
        }),
    );
  },
);

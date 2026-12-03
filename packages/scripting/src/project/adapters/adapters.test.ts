import { describe, expect } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest, memoryProcessRunner } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { PackageManager } from "../domain/scaffold.ts";
import { customTemplate } from "../domain/template.ts";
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

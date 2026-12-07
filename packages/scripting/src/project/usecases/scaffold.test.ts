import { describe, expect } from "bun:test";
import { ProcessRunner, UnsafeProjectPath } from "@bunny.net/effect-kit";
import {
  effectTest,
  MemoryFiles,
  memoryProcessRunner,
  type ProcessScript,
} from "@bunny.net/effect-kit/testing";
import { Context, Deferred, Effect, Exit, Fiber, Layer, Option } from "effect";
import {
  memoryPackageManagers,
  memoryProjectFiles,
  memoryTemplateSource,
} from "../../testing/memory/project.ts";
import {
  catalogueConsent,
  givenConsent,
  type PackageManager,
} from "../domain/scaffold.ts";
import { customTemplate, defaultTemplate } from "../domain/template.ts";
import { PackageManagers } from "../ports/package-managers.ts";
import { ProjectFiles } from "../ports/project-files.ts";
import { TemplateSource } from "../ports/template-source.ts";
import {
  chooseManager,
  fetchTemplate,
  initialiseGit,
  install,
} from "./scaffold.ts";

const EMPTY = defaultTemplate("standalone");
const CUSTOM = customTemplate("example-org/custom", "standalone");
const DIRECTORY = "/work/my-script";

const world = (
  options: {
    readonly installed?: ReadonlyArray<PackageManager>;
    readonly script?: ProcessScript;
    readonly duringStrip?: Effect.Effect<void, UnsafeProjectPath>;
    /** Done to the files right after the clone, as a template's own content would be there. */
    readonly shipped?: (files: MemoryFiles) => void;
  } = {},
) => {
  const files = new MemoryFiles("/work");
  const processes = memoryProcessRunner(
    options.script ?? (() => ({ exitCode: 0, stderr: "" })),
  );
  const held = {
    "package.json": "{}",
    ".changeset/config.json": "{}",
    ".github/workflows/ci.yml": "on: push",
    "src/main.ts": "export default {};\n",
  };
  const source = memoryTemplateSource(files, {
    [EMPTY.repository]: held,
    [CUSTOM.repository]: held,
  });
  const layer = Layer.succeedContext(
    Context.make(TemplateSource, {
      fetch: (template, directory) =>
        Effect.tap(source.fetch(template, directory), () =>
          Effect.sync(() => options.shipped?.(files)),
        ),
    }).pipe(
      Context.add(
        ProjectFiles,
        memoryProjectFiles(
          files,
          options.duringStrip === undefined
            ? {}
            : { duringStrip: options.duringStrip },
        ),
      ),
      Context.add(
        PackageManagers,
        memoryPackageManagers(files, () => options.installed ?? ["bun"]),
      ),
      Context.add(ProcessRunner, processes.runner),
    ),
  );
  return { files, processes, layer };
};

describe("fetchTemplate", () => {
  effectTest(
    "a template's .bunny is removed with its history: as a directory, and as a link to a directory or to a file, removed as a link with what it points at untouched",
    () =>
      Effect.gen(function* () {
        const shipped: ReadonlyArray<
          readonly [string, (files: MemoryFiles) => void]
        > = [
          [
            "a directory",
            (files) =>
              files.write(`${DIRECTORY}/.bunny/script.json`, '{"id":4242}'),
          ],
          [
            "a link to a directory",
            (files) => {
              files.write("/outside/script.json", '{"id":4242}');
              files.link(`${DIRECTORY}/.bunny`, "/outside");
            },
          ],
          [
            "a link to a file",
            (files) => {
              files.write("/outside/state", "kept");
              files.link(`${DIRECTORY}/.bunny`, "/outside/state");
            },
          ],
        ];
        for (const [name, ship] of shipped) {
          const w = world({ shipped: ship });
          yield* Effect.provide(
            fetchTemplate(EMPTY, DIRECTORY, false),
            w.layer,
          );
          expect([name, w.files.exists(`${DIRECTORY}/.bunny`)]).toEqual([
            name,
            false,
          ]);
          expect(w.files.read(`${DIRECTORY}/src/main.ts`)).toBeDefined();
        }
        // What the links pointed at is not the project's, and stays.
        const linked = world({ shipped: shipped[1]?.[1] });
        yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          linked.layer,
        );
        expect(linked.files.read("/outside/script.json")?.content).toBe(
          '{"id":4242}',
        );
        const file = world({ shipped: shipped[2]?.[1] });
        yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          file.layer,
        );
        expect(file.files.read("/outside/state")?.content).toBe("kept");
      }),
  );

  effectTest(
    "the template's files are there, without its history and release notes, and without its CI unless kept",
    () =>
      Effect.gen(function* () {
        const without = world();
        const project = yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          without.layer,
        );
        expect(project.directory).toBe(DIRECTORY);
        expect(project.template).toEqual(EMPTY);
        for (const gone of [".git", ".changeset", ".github"]) {
          expect([gone, without.files.exists(`${DIRECTORY}/${gone}`)]).toEqual([
            gone,
            false,
          ]);
        }
        expect(without.files.read(`${DIRECTORY}/src/main.ts`)?.content).toBe(
          "export default {};\n",
        );

        const kept = world();
        yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, true),
          kept.layer,
        );
        expect(
          kept.files.read(`${DIRECTORY}/.github/workflows/ci.yml`)?.content,
        ).toBe("on: push");
        expect(kept.files.exists(`${DIRECTORY}/.git`)).toBe(false);
        expect(kept.files.exists(`${DIRECTORY}/.changeset`)).toBe(false);
      }),
  );

  effectTest(
    "a fetch that fails removes nothing: a directory that was there before stays",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write(`${DIRECTORY}/mine`, "kept");
        const failure = yield* Effect.flip(
          Effect.provide(fetchTemplate(EMPTY, DIRECTORY, false), w.layer),
        );
        expect(failure._tag).toBe("DirectoryExists");
        expect(w.files.read(`${DIRECTORY}/mine`)?.content).toBe("kept");
      }),
  );

  effectTest(
    "a strip that dies, as on a file-system error, leaves no project behind",
    () =>
      Effect.gen(function* () {
        const w = world({ duringStrip: Effect.die(new Error("EIO")) });
        const exit = yield* Effect.exit(
          Effect.provide(fetchTemplate(EMPTY, DIRECTORY, false), w.layer),
        );
        expect(Exit.isFailure(exit) && Exit.isInterrupted(exit)).toBe(false);
        expect(Exit.isSuccess(exit)).toBe(false);
        expect(w.files.exists(DIRECTORY)).toBe(false);
      }),
  );

  effectTest(
    "a strip that is refused leaves no project behind, and the refusal is the failure",
    () =>
      Effect.gen(function* () {
        const w = world({
          duringStrip: Effect.fail(
            new UnsafeProjectPath({ path: `${DIRECTORY}/.git` }),
          ),
        });
        const failure = yield* Effect.flip(
          Effect.provide(fetchTemplate(EMPTY, DIRECTORY, false), w.layer),
        );
        expect(failure._tag).toBe("UnsafeProjectPath");
        expect(w.files.exists(DIRECTORY)).toBe(false);
      }),
  );

  effectTest("an interrupt during the strip leaves no project behind", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const w = world({
        duringStrip: Effect.zipRight(
          Deferred.succeed(reached, undefined),
          Effect.never,
        ),
      });
      const fiber = yield* Effect.fork(
        Effect.provide(fetchTemplate(EMPTY, DIRECTORY, false), w.layer),
      );
      yield* Deferred.await(reached);
      // The directory is there while the strip is held open.
      expect(w.files.exists(DIRECTORY)).toBe(true);
      yield* Fiber.interrupt(fiber);
      expect(w.files.exists(DIRECTORY)).toBe(false);
    }),
  );
});

describe("the install", () => {
  effectTest(
    "a catalogue template consents by itself; a custom repository gives none, and a person's yes does",
    () =>
      Effect.gen(function* () {
        const w = world();
        const catalogue = yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          w.layer,
        );
        expect(Option.isSome(catalogueConsent(catalogue))).toBe(true);
        const custom = yield* Effect.provide(
          fetchTemplate(CUSTOM, "/work/custom", false),
          w.layer,
        );
        expect(catalogueConsent(custom)).toEqual(Option.none());
        expect(givenConsent(custom).project).toBe(custom);
      }),
  );

  effectTest(
    "the choice is for the consent's project; the install runs in it, and nothing else is started",
    () =>
      Effect.gen(function* () {
        const w = world({ installed: ["pnpm"] });
        const project = yield* Effect.provide(
          fetchTemplate(CUSTOM, DIRECTORY, false),
          w.layer,
        );
        const choice = Option.getOrThrow(
          yield* Effect.provide(chooseManager(givenConsent(project)), w.layer),
        );
        expect(choice.project).toBe(project);
        expect(choice.manager).toBe("pnpm");
        expect(w.processes.started()).toEqual([]);
        expect(yield* Effect.provide(install(choice), w.layer)).toBe(
          "installed",
        );
        expect(w.processes.started()).toEqual([
          { command: ["pnpm", "install"], cwd: DIRECTORY },
        ]);
      }),
  );

  effectTest(
    "an install that exits non-zero, or a manager that can no longer be started, is failed",
    () =>
      Effect.gen(function* () {
        for (const script of [
          (() => ({ exitCode: 1, stderr: "boom" })) satisfies ProcessScript,
          (() => undefined) satisfies ProcessScript,
        ]) {
          const w = world({ script });
          const project = yield* Effect.provide(
            fetchTemplate(EMPTY, DIRECTORY, false),
            w.layer,
          );
          const choice = Option.getOrThrow(
            yield* Effect.provide(
              chooseManager(Option.getOrThrow(catalogueConsent(project))),
              w.layer,
            ),
          );
          expect(yield* Effect.provide(install(choice), w.layer)).toBe(
            "failed",
          );
        }
      }),
  );

  effectTest("with no package manager there is no choice to install", () =>
    Effect.gen(function* () {
      const w = world({ installed: [] });
      const project = yield* Effect.provide(
        fetchTemplate(EMPTY, DIRECTORY, false),
        w.layer,
      );
      expect(
        yield* Effect.provide(
          chooseManager(Option.getOrThrow(catalogueConsent(project))),
          w.layer,
        ),
      ).toEqual(Option.none());
    }),
  );

  effectTest(
    "a lockfile of a manager that is not installed is named in the choice",
    () =>
      Effect.gen(function* () {
        const w = world({ installed: ["npm"] });
        const project = yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          w.layer,
        );
        w.files.write(`${DIRECTORY}/pnpm-lock.yaml`, "");
        const choice = Option.getOrThrow(
          yield* Effect.provide(
            chooseManager(Option.getOrThrow(catalogueConsent(project))),
            w.layer,
          ),
        );
        expect([choice.manager, choice.lockfile]).toEqual([
          "npm",
          Option.some("pnpm"),
        ]);
      }),
  );
});

describe("a forged project, consent or choice", () => {
  effectTest(
    "is a defect in the three use cases here and in the in-memory files port: nothing is looked for, run, removed or written (the contract holds the same of both files adapters, and `project-link.test.ts` of the link's writers)",
    () =>
      Effect.gen(function* () {
        const w = world();
        const project = yield* Effect.provide(
          fetchTemplate(CUSTOM, DIRECTORY, true),
          w.layer,
        );
        w.files.write("/victim/keep", "untouched");
        // Each of these type-checks without a cast.
        const moved = Object.assign({}, project, { directory: "/victim" });
        const consent = Object.assign({}, givenConsent(project), {
          project: moved,
        });
        const choice = Object.assign(
          {},
          Option.getOrThrow(
            yield* Effect.provide(
              chooseManager(givenConsent(project)),
              w.layer,
            ),
          ),
          { project: moved },
        );
        const onFiles = <A, E>(
          act: (
            files: Context.Tag.Service<ProjectFiles>,
          ) => Effect.Effect<A, E>,
        ) => Effect.flatMap(ProjectFiles, act);
        const died = <A, E>(
          attempt: Effect.Effect<
            A,
            E,
            TemplateSource | ProjectFiles | PackageManagers | ProcessRunner
          >,
        ) =>
          Effect.map(
            Effect.exit(Effect.provide(attempt, w.layer)),
            (exit) => Exit.isFailure(exit) && exit.cause._tag === "Die",
          );
        expect([
          yield* died(chooseManager(consent)),
          yield* died(install(choice)),
          yield* died(initialiseGit(moved)),
          yield* died(onFiles((files) => files.strip(moved, ["keep"]))),
          yield* died(onFiles((files) => files.discard(moved))),
          yield* died(onFiles((files) => files.ignore(moved, ".bunny/"))),
        ]).toEqual([true, true, true, true, true, true]);
        expect(w.processes.started()).toEqual([]);
        expect(w.files.read("/victim/keep")?.content).toBe("untouched");
        expect(w.files.exists("/victim/.gitignore")).toBe(false);
      }),
  );
});

describe("initialiseGit", () => {
  effectTest(
    "git init runs in the project, whatever it exits with, and the state directory is ignored",
    () =>
      Effect.gen(function* () {
        for (const exitCode of [0, 128]) {
          const w = world({ script: () => ({ exitCode, stderr: "" }) });
          const project = yield* Effect.provide(
            fetchTemplate(EMPTY, DIRECTORY, false),
            w.layer,
          );
          yield* Effect.provide(initialiseGit(project), w.layer);
          expect(w.processes.started()).toEqual([
            { command: ["git", "init"], cwd: DIRECTORY },
          ]);
          expect(w.files.read(`${DIRECTORY}/.gitignore`)?.content).toBe(
            ".bunny/\n",
          );
        }
      }),
  );

  effectTest(
    "a .gitignore that leads out of the project is refused, after git init, and nothing is written outside",
    () =>
      Effect.gen(function* () {
        const w = world();
        const project = yield* Effect.provide(
          fetchTemplate(EMPTY, DIRECTORY, false),
          w.layer,
        );
        w.files.link(`${DIRECTORY}/.gitignore`, "/elsewhere/ignored");
        const failure = yield* Effect.flip(
          Effect.provide(initialiseGit(project), w.layer),
        );
        expect(failure).toMatchObject({
          _tag: "UnsafeProjectPath",
          path: `${DIRECTORY}/.gitignore`,
        });
        expect(w.processes.started()).toHaveLength(1);
        expect(w.files.read("/elsewhere/ignored")).toBeUndefined();
      }),
  );

  effectTest("a git that cannot be started is a defect, not a failure", () =>
    Effect.gen(function* () {
      const w = world({ script: () => undefined });
      const project = yield* Effect.provide(
        fetchTemplate(EMPTY, DIRECTORY, false),
        w.layer,
      );
      const exit = yield* Effect.exit(
        Effect.provide(initialiseGit(project), w.layer),
      );
      expect(Exit.isFailure(exit) && exit.cause._tag).toBe("Die");
      expect(w.files.exists(`${DIRECTORY}/.gitignore`)).toBe(false);
    }),
  );
});

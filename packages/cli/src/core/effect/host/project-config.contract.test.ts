import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PROJECT_CONFIG_FILE } from "@bunny.net/effect-kit";
import {
  type ProjectConfigSubject,
  projectConfigContract,
  runContract,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option, type Scope } from "effect";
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
    const found = yield* Effect.either(
      liveProjectConfig({ cwd: () => nested }).read(),
    );
    return { root, nested, found };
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
          const { found, nested } = yield* inProject(plant);
          expect(
            Either.getOrThrowWith(Either.flip(found), String),
          ).toMatchObject({
            _tag: "ProjectFileUnavailable",
            // The file, never the directory it was looked for in.
            path: join(nested, PROJECT_CONFIG_FILE),
            operation: "read",
            code,
          });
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
        const found = yield* liveProjectConfig({ cwd: () => project }).read();
        expect(found).toEqual(Option.some({ text: "{}", path }));
      }),
    ));
});

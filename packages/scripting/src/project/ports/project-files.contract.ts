import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { FetchedProject } from "../domain/scaffold.ts";
import type { ProjectFilesService } from "./project-files.ts";

/** What a `ProjectFiles` contract case is handed. */
export interface ProjectFilesSubject {
  readonly files: ProjectFilesService;
  /** A project whose directory exists and holds `src/main.ts`. */
  readonly project: FetchedProject;
  /** A directory that exists and is not under the project's. */
  readonly outside: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  readonly plantFile: (path: string, content: string) => Effect.Effect<void>;
  /** Make `path` a symbolic link to `target`. */
  readonly plantLink: (path: string, target: string) => Effect.Effect<void>;
  /** The text of the file at `path`, following links. */
  readonly read: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Whether anything is at `path` itself, a link included. */
  readonly present: (path: string) => Effect.Effect<boolean>;
}

export const projectFilesContract = defineContract<ProjectFilesSubject>(
  "ProjectFiles",
  {
    "exists says whether anything is at a path: a file, a directory, a link, or nothing":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantLink(s.join(root, "dangling"), s.join(root, "nowhere"));
          expect(yield* s.files.exists(root)).toBe(true);
          expect(yield* s.files.exists(s.join(root, "src", "main.ts"))).toBe(
            true,
          );
          expect(yield* s.files.exists(s.join(root, "dangling"))).toBe(true);
          expect(yield* s.files.exists(s.join(root, "absent"))).toBe(false);
        }),

    "strip removes the named entries, files and directories, and leaves the rest":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantFile(s.join(root, ".git", "HEAD"), "ref");
          yield* s.plantFile(
            s.join(root, ".github", "workflows", "ci.yml"),
            "",
          );
          yield* s.plantFile(s.join(root, "notes"), "a file");
          yield* s.files.strip(s.project, [
            ".git",
            ".github",
            "notes",
            "absent",
          ]);
          expect(yield* s.present(s.join(root, ".git"))).toBe(false);
          expect(yield* s.present(s.join(root, ".github"))).toBe(false);
          expect(yield* s.present(s.join(root, "notes"))).toBe(false);
          expect(yield* s.read(s.join(root, "src", "main.ts"))).toEqual(
            Option.some("export default {};\n"),
          );
        }),

    "strip removes a link as a link: what it points at stays": (s) =>
      Effect.gen(function* () {
        const root = s.project.directory;
        yield* s.plantFile(s.join(s.outside, "victim", "file"), "untouched");
        yield* s.plantLink(
          s.join(root, ".github"),
          s.join(s.outside, "victim"),
        );
        yield* s.files.strip(s.project, [".github"]);
        expect(yield* s.present(s.join(root, ".github"))).toBe(false);
        expect(yield* s.read(s.join(s.outside, "victim", "file"))).toEqual(
          Option.some("untouched"),
        );
      }),

    "strip refuses a name that is not one path segment, and then removes nothing":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantFile(s.join(root, ".git", "HEAD"), "ref");
          yield* s.plantFile(s.join(s.outside, "victim"), "untouched");
          for (const name of ["../outside", "src/main.ts", "..", ".", ""]) {
            const failure = yield* Effect.flip(
              s.files.strip(s.project, [".git", name]),
            );
            expect([name, failure._tag]).toEqual([name, "UnsafeProjectPath"]);
          }
          expect(yield* s.read(s.join(root, ".git", "HEAD"))).toEqual(
            Option.some("ref"),
          );
          expect(yield* s.read(s.join(root, "src", "main.ts"))).toEqual(
            Option.some("export default {};\n"),
          );
          expect(yield* s.read(s.join(s.outside, "victim"))).toEqual(
            Option.some("untouched"),
          );
        }),

    "discard removes the project's directory and all it holds, and a link in it as a link":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantFile(s.join(s.outside, "victim", "file"), "untouched");
          yield* s.plantLink(
            s.join(root, "linked"),
            s.join(s.outside, "victim"),
          );
          yield* s.files.discard(s.project);
          expect(yield* s.present(root)).toBe(false);
          expect(yield* s.read(s.join(s.outside, "victim", "file"))).toEqual(
            Option.some("untouched"),
          );
        }),

    "a project this package did not make is a defect for strip, discard and ignore: nothing is removed or written":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.outside, "keep"), "untouched");
          // Type-checks without a cast: the compiler refuses a spread and not `Object.assign`.
          const moved = Object.assign({}, s.project, { directory: s.outside });
          for (const act of [
            s.files.strip(moved, ["keep"]),
            s.files.discard(moved),
            s.files.ignore(moved, ".bunny/"),
          ]) {
            const exit = yield* Effect.exit(act);
            expect(exit._tag === "Failure" && exit.cause._tag).toBe("Die");
          }
          expect(yield* s.read(s.join(s.outside, "keep"))).toEqual(
            Option.some("untouched"),
          );
          expect(yield* s.present(s.join(s.outside, ".gitignore"))).toBe(false);
        }),

    "hasPackageJson follows a link, and says whether the project has one": (
      s,
    ) =>
      Effect.gen(function* () {
        const root = s.project.directory;
        yield* s.plantFile(s.join(root, "config", "package.json"), "{}");
        yield* s.plantLink(
          s.join(root, "package.json"),
          s.join(root, "config", "package.json"),
        );
        expect(yield* s.files.hasPackageJson(s.project)).toBe(true);
      }),

    "hasPackageJson says whether the project has one": (s) =>
      Effect.gen(function* () {
        expect(yield* s.files.hasPackageJson(s.project)).toBe(false);
        yield* s.plantFile(s.join(s.project.directory, "package.json"), "{}");
        expect(yield* s.files.hasPackageJson(s.project)).toBe(true);
      }),

    "ignore makes the .gitignore when there is none": (s) =>
      Effect.gen(function* () {
        yield* s.files.ignore(s.project, ".bunny/");
        expect(
          yield* s.read(s.join(s.project.directory, ".gitignore")),
        ).toEqual(Option.some(".bunny/\n"));
      }),

    "ignore adds a line to a .gitignore, after a line break when its last line has none":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.project.directory, ".gitignore");
          yield* s.plantFile(path, "node_modules");
          yield* s.files.ignore(s.project, ".bunny/");
          expect(yield* s.read(path)).toEqual(
            Option.some("node_modules\n.bunny/\n"),
          );
          yield* s.plantFile(path, "dist\n");
          yield* s.files.ignore(s.project, ".bunny/");
          expect(yield* s.read(path)).toEqual(Option.some("dist\n.bunny/\n"));
        }),

    "ignore leaves a .gitignore that already holds the entry's name": (s) =>
      Effect.gen(function* () {
        const path = s.join(s.project.directory, ".gitignore");
        for (const held of [".bunny/\n", ".bunny\n", "# keep .bunny out"]) {
          yield* s.plantFile(path, held);
          yield* s.files.ignore(s.project, ".bunny/");
          expect(yield* s.read(path)).toEqual(Option.some(held));
        }
      }),

    "ignore refuses a .gitignore that is a link out of the project, and writes nothing":
      (s) =>
        Effect.gen(function* () {
          const path = s.join(s.project.directory, ".gitignore");
          for (const target of [
            s.join(s.outside, "ignored"),
            s.join(s.outside, "not-yet"),
          ]) {
            yield* s.files.strip(s.project, [".gitignore"]);
            yield* s.plantFile(s.join(s.outside, "ignored"), "untouched");
            yield* s.plantLink(path, target);
            const failure = yield* Effect.flip(
              s.files.ignore(s.project, ".bunny/"),
            );
            expect(failure).toMatchObject({ _tag: "UnsafeProjectPath", path });
          }
          expect(yield* s.read(s.join(s.outside, "ignored"))).toEqual(
            Option.some("untouched"),
          );
          expect(yield* s.present(s.join(s.outside, "not-yet"))).toBe(false);
        }),

    "ignore follows a .gitignore that is a link inside the project": (s) =>
      Effect.gen(function* () {
        const root = s.project.directory;
        yield* s.plantFile(s.join(root, "config", "ignore"), "dist\n");
        yield* s.plantLink(
          s.join(root, ".gitignore"),
          s.join(root, "config", "ignore"),
        );
        yield* s.files.ignore(s.project, ".bunny/");
        expect(yield* s.read(s.join(root, "config", "ignore"))).toEqual(
          Option.some("dist\n.bunny/\n"),
        );
      }),
  },
);

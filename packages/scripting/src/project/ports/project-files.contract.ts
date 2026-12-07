import { expect } from "bun:test";
import {
  PLAIN_FILE_LIMIT,
  PROJECT_CONFIG_READ_LIMIT,
} from "@bunny.net/effect-kit";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { NESTED_BUDGET, type NestedFile } from "../domain/nested.ts";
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

    "a project this package did not make is a defect for strip, discard, ignore and filesBelow: nothing is removed, written or read":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.outside, "keep"), "untouched");
          yield* s.plantFile(
            s.join(s.outside, "below", "bunny.jsonc"),
            '{ "scripts": { "id": 1 } }',
          );
          // Type-checks without a cast: the compiler refuses a spread and not `Object.assign`.
          const moved = Object.assign({}, s.project, { directory: s.outside });
          const judged: string[] = [];
          for (const act of [
            s.files.strip(moved, ["keep"]),
            s.files.discard(moved),
            s.files.ignore(moved, ".bunny/"),
            s.files.filesBelow(moved, (file) => {
              judged.push(file.path);
              return Option.some(file.path);
            }),
          ]) {
            const exit = yield* Effect.exit(act);
            expect(exit._tag === "Failure" && exit.cause._tag).toBe("Die");
          }
          expect(judged).toEqual([]);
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

    "filesBelow answers the bunny.jsonc and the link file of each directory below, nearest first, with their text; not the project's own":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantFile(s.join(root, "bunny.jsonc"), "root");
          yield* s.plantFile(s.join(root, ".bunny", "script.json"), "root");
          yield* s.plantFile(s.join(root, "worker", "bunny.jsonc"), "worker");
          yield* s.plantFile(
            s.join(root, "worker", ".bunny", "script.json"),
            "worker link",
          );
          yield* s.plantFile(
            s.join(root, "apps", "edge", "bunny.jsonc"),
            "edge",
          );
          const shown = (file: NestedFile) => [
            file.kind,
            file.path,
            file.directory,
            file.text,
          ];
          const walk = yield* s.files.filesBelow(s.project, (file) =>
            Option.some(shown(file)),
          );
          expect(walk.cut).toBe(false);
          expect(walk.found).toEqual([
            [
              "config",
              s.join(root, "worker", "bunny.jsonc"),
              s.join(root, "worker"),
              "worker",
            ],
            [
              "link",
              s.join(root, "worker", ".bunny", "script.json"),
              s.join(root, "worker"),
              "worker link",
            ],
            [
              "config",
              s.join(root, "apps", "edge", "bunny.jsonc"),
              s.join(root, "apps", "edge"),
              "edge",
            ],
          ]);
        }),

    "filesBelow does not enter node_modules or .git, follows no link, and reads no file over its bound":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          yield* s.plantFile(
            s.join(root, "node_modules", "dep", "bunny.jsonc"),
            "dep",
          );
          yield* s.plantFile(s.join(root, "a", ".git", "bunny.jsonc"), "git");
          yield* s.plantFile(s.join(s.outside, "far", "bunny.jsonc"), "far");
          yield* s.plantFile(
            s.join(s.outside, "far", ".bunny", "script.json"),
            "far link",
          );
          // A directory that is a link, a file that is a link, and a .bunny that is a link.
          yield* s.plantLink(s.join(root, "linked"), s.join(s.outside, "far"));
          yield* s.plantLink(
            s.join(root, "b", "bunny.jsonc"),
            s.join(s.outside, "far", "bunny.jsonc"),
          );
          yield* s.plantLink(
            s.join(root, "b", ".bunny"),
            s.join(s.outside, "far", ".bunny"),
          );
          yield* s.plantLink(
            s.join(root, "c", ".bunny", "script.json"),
            s.join(s.outside, "far", ".bunny", "script.json"),
          );
          // One byte over each bound, and each bound exactly.
          yield* s.plantFile(
            s.join(root, "d", "bunny.jsonc"),
            "x".repeat(PROJECT_CONFIG_READ_LIMIT + 1),
          );
          yield* s.plantFile(
            s.join(root, "d", ".bunny", "script.json"),
            "x".repeat(PLAIN_FILE_LIMIT + 1),
          );
          yield* s.plantFile(
            s.join(root, "e", "bunny.jsonc"),
            "x".repeat(PROJECT_CONFIG_READ_LIMIT),
          );
          yield* s.plantFile(
            s.join(root, "e", ".bunny", "script.json"),
            "x".repeat(PLAIN_FILE_LIMIT),
          );
          const walk = yield* s.files.filesBelow(s.project, (file) =>
            Option.some([file.kind, file.path, file.text.length]),
          );
          expect(walk.cut).toBe(false);
          expect(walk.found).toEqual([
            [
              "config",
              s.join(root, "e", "bunny.jsonc"),
              PROJECT_CONFIG_READ_LIMIT,
            ],
            [
              "link",
              s.join(root, "e", ".bunny", "script.json"),
              PLAIN_FILE_LIMIT,
            ],
          ]);
        }),

    "filesBelow hands each file to its judge as it is read and keeps what the judge answers; past NESTED_BUDGET bytes read it stops and answers cut":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          // Over its own bound: passed over, and not counted.
          yield* s.plantFile(
            s.join(root, "0", "bunny.jsonc"),
            "x".repeat(PROJECT_CONFIG_READ_LIMIT + 1),
          );
          // Eight files at the bound make the budget exactly: all are read.
          const full = ["a", "b", "c", "d", "e", "f", "g", "h"];
          expect(full.length * PROJECT_CONFIG_READ_LIMIT).toBe(NESTED_BUDGET);
          for (const name of full) {
            yield* s.plantFile(
              s.join(root, name, "bunny.jsonc"),
              "x".repeat(PROJECT_CONFIG_READ_LIMIT),
            );
          }
          // One byte more than what remains: the walk stops here.
          yield* s.plantFile(s.join(root, "i", "bunny.jsonc"), "y");
          yield* s.plantFile(s.join(root, "j", "bunny.jsonc"), "z");
          const at = (name: string) => s.join(root, name, "bunny.jsonc");
          const judged: string[] = [];
          const walk = yield* s.files.filesBelow(s.project, (file) => {
            judged.push(file.path);
            return file.path === at("c")
              ? Option.none()
              : Option.some(file.text.length);
          });
          expect(judged).toEqual(full.map(at));
          expect(walk.found).toEqual(
            Array.from(
              { length: full.length - 1 },
              () => PROJECT_CONFIG_READ_LIMIT,
            ),
          );
          expect(walk.cut).toBe(true);
        }),

    "filesBelow counts NESTED_BUDGET in bytes, not characters: eight files of two-byte text at the bound spend it, and the ninth is not read":
      (s) =>
        Effect.gen(function* () {
          const root = s.project.directory;
          // "é" is two bytes in UTF-8: each file is at its bound in bytes, and holds half as many characters.
          const text = "é".repeat(PROJECT_CONFIG_READ_LIMIT / 2);
          expect(new TextEncoder().encode(text).length).toBe(
            PROJECT_CONFIG_READ_LIMIT,
          );
          const full = ["a", "b", "c", "d", "e", "f", "g", "h"];
          for (const name of full) {
            yield* s.plantFile(s.join(root, name, "bunny.jsonc"), text);
          }
          yield* s.plantFile(s.join(root, "i", "bunny.jsonc"), "y");
          const walk = yield* s.files.filesBelow(s.project, (file) =>
            Option.some(file.text.length),
          );
          expect(walk.found).toEqual(
            full.map(() => PROJECT_CONFIG_READ_LIMIT / 2),
          );
          expect(walk.cut).toBe(true);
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

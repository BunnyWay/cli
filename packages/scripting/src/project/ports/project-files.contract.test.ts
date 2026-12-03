import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { MemoryFiles, runContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option, type Scope } from "effect";
import { memoryProjectFiles } from "../../testing/memory/project.ts";
import { fsProjectFiles } from "../adapters/fs-project-files.ts";
import { fetchedProject } from "../domain/scaffold.ts";
import { defaultTemplate } from "../domain/template.ts";
import {
  type ProjectFilesSubject,
  projectFilesContract,
} from "./project-files.contract.ts";

const TEMPLATE = defaultTemplate("standalone");

const inMemory: Effect.Effect<ProjectFilesSubject> = Effect.sync(() => {
  const files = new MemoryFiles("/work");
  files.write("/work/project/src/main.ts", "export default {};\n");
  files.write("/elsewhere/.keep", "");
  return {
    files: memoryProjectFiles(files),
    project: fetchedProject("/work/project", TEMPLATE),
    outside: "/elsewhere",
    join: posix.join,
    plantFile: (path, content) => Effect.sync(() => files.write(path, content)),
    plantLink: (path, target) => Effect.sync(() => files.link(path, target)),
    read: (path) =>
      Effect.sync(() =>
        Option.map(
          Option.fromNullable(files.read(path)),
          (file) => file.content,
        ),
      ),
    present: (path) => Effect.sync(() => files.exists(path)),
  };
});

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const onDisk: Effect.Effect<ProjectFilesSubject, never, Scope.Scope> =
  Effect.map(
    Effect.acquireRelease(
      Effect.sync(() =>
        realpathSync(mkdtempSync(join(tmpdir(), "project-files-"))),
      ),
      (sandbox) =>
        Effect.sync(() => rmSync(sandbox, { recursive: true, force: true })),
    ),
    (sandbox) => {
      const root = join(sandbox, "project");
      const outside = join(sandbox, "elsewhere");
      mkdirSync(join(root, "src"), { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(root, "src", "main.ts"), "export default {};\n");
      return {
        files: fsProjectFiles,
        project: fetchedProject(root, TEMPLATE),
        outside,
        join,
        plantFile: (path, content) =>
          Effect.sync(() => {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, content);
          }),
        plantLink: (path, target) =>
          Effect.sync(() => {
            mkdirSync(dirname(path), { recursive: true });
            symlinkSync(target, path);
          }),
        read: (path) =>
          Effect.sync(() => {
            try {
              return Option.some(readFileSync(path, "utf-8"));
            } catch {
              return Option.none();
            }
          }),
        present: (path) => Effect.sync(() => present(path)),
      };
    },
  );

runContract(projectFilesContract, {
  "in memory": inMemory,
  "on disk": onDisk,
});

import { posix } from "node:path";
import { Effect, Option } from "effect";
import { runContract } from "../testing/contract.ts";
import { MemoryFiles } from "../testing/memory-files.ts";
import { memoryProjectDirectory } from "../testing/project-directory.ts";
import {
  type ProjectDirectorySubject,
  projectDirectoryContract,
} from "./project-directory.contract.ts";

const inMemory: Effect.Effect<ProjectDirectorySubject> = Effect.sync(() => {
  const files = new MemoryFiles("/work/project/packages/app");
  return {
    projects: memoryProjectDirectory(files),
    root: "/work/project",
    nested: "/work/project/packages/app",
    outside: "/elsewhere",
    sibling: "/work/project-backup",
    relative: posix.relative,
    join: posix.join,
    plantFile: (path, content, mode) =>
      Effect.sync(() => files.write(path, content, mode)),
    plantLink: (path, target) => Effect.sync(() => files.link(path, target)),
    inspect: (path) => Effect.sync(() => Option.fromNullable(files.read(path))),
  };
});

runContract(projectDirectoryContract, {
  "in memory": inMemory,
});

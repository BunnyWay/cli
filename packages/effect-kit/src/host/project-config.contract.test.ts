import { posix } from "node:path";
import { Effect } from "effect";
import { runContract } from "../testing/contract.ts";
import {
  type MemoryConfigFile,
  memoryProjectConfig,
} from "../testing/project-config.ts";
import {
  type ProjectConfigSubject,
  projectConfigContract,
} from "./project-config.contract.ts";

const inMemory: Effect.Effect<ProjectConfigSubject> = Effect.sync(() => {
  const files = new Map<string, MemoryConfigFile>();
  const nested = "/work/project/packages/app";
  return {
    config: memoryProjectConfig(files, { cwd: nested }),
    root: "/work/project",
    nested,
    join: posix.join,
    plant: (path, text) => Effect.sync(() => void files.set(path, { text })),
    plantUnreadable: (path) =>
      Effect.sync(() => {
        files.set(path, { unreadable: "EISDIR" });
        return "EISDIR";
      }),
  };
});

runContract(projectConfigContract, { "in memory": inMemory });

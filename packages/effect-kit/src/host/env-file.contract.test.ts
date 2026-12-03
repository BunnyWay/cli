import { posix } from "node:path";
import { Effect } from "effect";
import { runContract } from "../testing/contract.ts";
import { type MemoryEnvFile, memoryEnvFile } from "../testing/env-file.ts";
import { type EnvFileSubject, envFileContract } from "./env-file.contract.ts";

const inMemory: Effect.Effect<EnvFileSubject> = Effect.sync(() => {
  const files = new Map<string, MemoryEnvFile>();
  return {
    envFiles: memoryEnvFile(files, "/work/project/packages/app"),
    root: "/work/project",
    nested: "/work/project/packages/app",
    join: posix.join,
    plant: (path, entries) =>
      Effect.sync(() => void files.set(path, { entries })),
    plantUnterminated: (path, key) =>
      Effect.sync(() => void files.set(path, { unterminated: [key] })),
  };
});

runContract(envFileContract, { "in memory": inMemory });

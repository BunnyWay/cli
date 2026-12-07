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
    remove: (path) => Effect.sync(() => void files.delete(path)),
    // The code is this adapter's own answer given back to it: in memory the clause holds the plumbing, and the live run holds the system's.
    refuseWrites: (path) =>
      Effect.sync(() => {
        const file = files.get(path);
        if (file?.text !== undefined) {
          files.set(path, { text: file.text, unwritable: "EACCES" });
        }
        return "EACCES";
      }),
    textAt: (path) =>
      Effect.sync(() => {
        const file = files.get(path);
        if (file?.text === undefined) throw new Error(`no text at ${path}`);
        return file.text;
      }),
    refusalsHold: true,
  };
});

runContract(projectConfigContract, { "in memory": inMemory });

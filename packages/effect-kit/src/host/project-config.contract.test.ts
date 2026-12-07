import { posix } from "node:path";
import { Effect } from "effect";
import { runContract } from "../testing/contract.ts";
import { MemoryFiles } from "../testing/memory-files.ts";
import {
  type MemoryConfigFile,
  type MemoryConfigRefusals,
  memoryProjectConfig,
  memoryProjectConfigOn,
} from "../testing/project-config.ts";
import {
  type ProjectConfigSubject,
  projectConfigContract,
} from "./project-config.contract.ts";

const inMemory: Effect.Effect<ProjectConfigSubject> = Effect.sync(() => {
  const files = new Map<string, MemoryConfigFile>();
  const nested = "/work/project/packages/app";
  let uncreatable: string | undefined;
  return {
    config: memoryProjectConfig(files, {
      cwd: nested,
      uncreatable: () => uncreatable,
    }),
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
    listing: (directory) =>
      Effect.sync(() =>
        [...files.keys()]
          .filter((path) => posix.dirname(path) === directory)
          .map((path) => posix.basename(path))
          .sort(),
      ),
    // The code is this adapter's own answer given back to it, as for `refuseWrites`.
    refuseCreation: () =>
      Effect.sync(() => {
        uncreatable = "EACCES";
        return "EACCES";
      }),
    plantLink: (path, target) =>
      Effect.sync(() => void files.set(path, { link: target })),
  };
});

/** The same clauses on the tree a template's clone writes, as `init`'s tests build it. Its refusals are the house's record, set as a test sets them. */
const onTree: Effect.Effect<ProjectConfigSubject> = Effect.sync(() => {
  const nested = "/work/project/packages/app";
  const files = new MemoryFiles(nested);
  const refusals: MemoryConfigRefusals = {};
  return {
    config: memoryProjectConfigOn(files, nested, refusals),
    root: "/work/project",
    nested,
    join: posix.join,
    plant: (path, text) =>
      Effect.sync(() => {
        files.removeTree(path);
        files.write(path, text);
      }),
    plantUnreadable: (path) =>
      Effect.sync(() => {
        files.removeTree(path);
        // A directory of that name: something lives under it.
        files.write(posix.join(path, "keep"), "");
        return "EISDIR";
      }),
    remove: (path) => Effect.sync(() => files.removeTree(path)),
    // The code is this adapter's own answer given back to it, as in the map's run.
    refuseWrites: (path) =>
      Effect.sync(() => {
        refusals.write = { ...refusals.write, [path]: "EACCES" };
        return "EACCES";
      }),
    textAt: (path) =>
      Effect.sync(() => {
        const file = files.read(path);
        if (file === undefined) throw new Error(`no text at ${path}`);
        return file.content;
      }),
    refusalsHold: true,
    // The tree has no listing of its own: the names the clauses use are asked one by one.
    listing: (directory) =>
      Effect.sync(() =>
        ["bunny.jsonc", "other.txt", "absent", "base.jsonc"]
          .filter((name) => files.exists(posix.join(directory, name)))
          .sort(),
      ),
    refuseCreation: () =>
      Effect.sync(() => {
        refusals.create = { ...refusals.create, [nested]: "EACCES" };
        return "EACCES";
      }),
    plantLink: (path, target) =>
      Effect.sync(() => {
        files.removeTree(path);
        files.link(path, target);
      }),
  };
});

runContract(projectConfigContract, {
  "in memory": inMemory,
  "on a tree in memory": onTree,
});

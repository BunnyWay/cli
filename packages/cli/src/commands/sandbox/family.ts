import { group } from "@/root/tree.ts";

/** `bunny sandbox`: hand-written over `@bunny.net/sandbox` and SSH. */
export const family = group("Manage sandboxes.", {
  create: () => import("./create.ts").then((m) => m.sandboxCreateLeaf),
  list: () => import("./list.ts").then((m) => m.sandboxListLeaf),
  delete: () => import("./delete.ts").then((m) => m.sandboxDeleteLeaf),
  exec: () => import("./exec.ts").then((m) => m.sandboxExecLeaf),
  ssh: () => import("./ssh.ts").then((m) => m.sandboxSshLeaf),
  cp: () => import("./cp.ts").then((m) => m.sandboxCpMovedLeaf),
  files: group(
    "Manage files inside a sandbox: list, copy.",
    {
      list: () => import("./files/list.ts").then((m) => m.sandboxFilesListLeaf),
      cp: () => import("./files/cp.ts").then((m) => m.sandboxFilesCpLeaf),
    },
    { aliases: ["file"] },
  ),
  url: group("Manage public URL endpoints for a sandbox.", {
    add: () => import("./url/add.ts").then((m) => m.sandboxUrlAddLeaf),
    list: () => import("./url/list.ts").then((m) => m.sandboxUrlListLeaf),
    remove: () => import("./url/remove.ts").then((m) => m.sandboxUrlRemoveLeaf),
  }),
  env: group("Manage persistent environment variables for a sandbox.", {
    set: () => import("./env/set.ts").then((m) => m.sandboxEnvSetLeaf),
    list: () => import("./env/list.ts").then((m) => m.sandboxEnvListLeaf),
    remove: () => import("./env/remove.ts").then((m) => m.sandboxEnvRemoveLeaf),
  }),
});

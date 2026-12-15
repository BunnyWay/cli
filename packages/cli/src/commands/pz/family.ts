import { group } from "@/root/tree.ts";

/** `bunny pz` (hidden): list, show, delete and purge are generated; create and link are hand-written. */
export const family = group("Manage pull zones.", {
  create: () => import("./create.ts").then((m) => m.pzCreateLeaf),
  link: () => import("./link.ts").then((m) => m.pzLinkLeaf),
  unlink: () => import("./unlink.ts").then((m) => m.pzUnlinkLeaf),
});

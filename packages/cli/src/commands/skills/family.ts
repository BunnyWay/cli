import { group } from "@/root/tree.ts";

/** `bunny skills`: the agent skill for AI coding tools. */
export const family = group("Install agent skills for AI coding tools.", {
  install: () => import("./install.ts").then((m) => m.skillsInstallLeaf),
  remove: () => import("./remove.ts").then((m) => m.skillsRemoveLeaf),
});

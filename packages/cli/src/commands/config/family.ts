import { group } from "@/root/tree.ts";

/** `bunny config`: the local config file and its profiles. */
export const family = group("Manage CLI configuration.", {
  init: () => import("./init.ts").then((m) => m.configInitLeaf),
  show: () => import("./show.ts").then((m) => m.configShowLeaf),
  profile: group("Manage configuration profiles.", {
    create: () =>
      import("./profile/create.ts").then((m) => m.profileCreateLeaf),
    delete: () =>
      import("./profile/delete.ts").then((m) => m.profileDeleteLeaf),
    list: () => import("./profile/list.ts").then((m) => m.profileListLeaf),
  }),
});

import { group } from "@/root/tree.ts";

export const family = group("Push and list images in the bunny.net registry.", {
  push: () => import("./push.ts").then((m) => m.registryPushLeaf),
  list: () => import("./list.ts").then((m) => m.registryListLeaf),
  tags: () => import("./tags.ts").then((m) => m.registryTagsLeaf),
});

import { group } from "@/root/tree.ts";

/** Hidden mount for the muscle-memory form `bunny auth login`; the leaves also register at the root. */
export const family = group(
  "Manage authentication.",
  {
    login: () => import("./login.ts").then((m) => m.authLoginLeaf),
    logout: () => import("./logout.ts").then((m) => m.authLogoutLeaf),
  },
  { hidden: true },
);

import { group } from "@/root/tree.ts";

/** `bunny db`: databases, their regions, tokens and migrations, plus the local shell and studio. */
export const family = group("Manage databases.", {
  create: () => import("./create.ts").then((m) => m.dbCreateLeaf),
  list: () => import("./list.ts").then((m) => m.dbListLeaf),
  show: () => import("./show.ts").then((m) => m.dbShowLeaf),
  usage: () => import("./usage.ts").then((m) => m.dbUsageLeaf),
  shell: () => import("./shell.ts").then((m) => m.dbShellLeaf),
  studio: () => import("./studio.ts").then((m) => m.dbStudioLeaf),
  quickstart: () => import("./quickstart.ts").then((m) => m.dbQuickstartLeaf),
  link: () => import("./link.ts").then((m) => m.dbLinkLeaf),
  tokens: group("Manage database auth tokens.", {
    create: () =>
      import("./tokens/create.ts").then((m) => m.dbTokensCreateLeaf),
    invalidate: () =>
      import("./tokens/invalidate.ts").then((m) => m.dbTokensInvalidateLeaf),
  }),
  migrations: group("Create and apply SQL migrations. (experimental)", {
    apply: () =>
      import("./migrations/apply.ts").then((m) => m.dbMigrationsApplyLeaf),
    create: () =>
      import("./migrations/create.ts").then((m) => m.dbMigrationsCreateLeaf),
    list: () =>
      import("./migrations/list.ts").then((m) => m.dbMigrationsListLeaf),
  }),
  regions: group("Manage database regions.", {
    add: () => import("./regions/add.ts").then((m) => m.dbRegionsAddLeaf),
    list: () => import("./regions/list.ts").then((m) => m.dbRegionsListLeaf),
    remove: () =>
      import("./regions/remove.ts").then((m) => m.dbRegionsRemoveLeaf),
    update: () =>
      import("./regions/update.ts").then((m) => m.dbRegionsUpdateLeaf),
  }),
  docs: () => import("./docs.ts").then((m) => m.dbDocsLeaf),
  delete: () => import("./delete.ts").then((m) => m.dbDeleteLeaf),
});

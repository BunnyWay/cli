import { group } from "@/root/tree.ts";

/** `bunny scripts`: each leaf is imported only when a run calls it or its group's help lists it. */
export const family = group("Manage Edge Scripts.", {
  create: () => import("./create.ts").then((m) => m.scriptsCreateLeaf),
  delete: () => import("./delete.ts").then((m) => m.scriptsDeleteLeaf),
  deploy: () => import("./deploy.ts").then((m) => m.scriptsDeployLeaf),
  deployments: group("Manage Edge Script deployments.", {
    list: () =>
      import("./deployments/list.ts").then((m) => m.scriptsDeploymentsListLeaf),
    publish: () =>
      import("./deployments/publish.ts").then(
        (m) => m.scriptsDeploymentsPublishLeaf,
      ),
  }),
  docs: () => import("./docs.ts").then((m) => m.scriptsDocsLeaf),
  domains: group(
    "Manage custom domains for an Edge Script.",
    {
      add: () =>
        import("./domains/add.ts").then((m) => m.scriptsDomainsAddLeaf),
      ssl: () =>
        import("./domains/ssl.ts").then((m) => m.scriptsDomainsSslLeaf),
      list: () =>
        import("./domains/list.ts").then((m) => m.scriptsDomainsListLeaf),
      remove: () =>
        import("./domains/remove.ts").then((m) => m.scriptsDomainsRemoveLeaf),
    },
    // Works, and stays out of help.
    { aliases: ["hostnames"] },
  ),
  env: group("Manage environment variables and secrets.", {
    list: () => import("./env/list.ts").then((m) => m.scriptsEnvListLeaf),
    pull: () => import("./env/pull.ts").then((m) => m.scriptsEnvPullLeaf),
    push: () => import("./env/push.ts").then((m) => m.scriptsEnvPushLeaf),
    remove: () => import("./env/remove.ts").then((m) => m.scriptsEnvRemoveLeaf),
    set: () => import("./env/set.ts").then((m) => m.scriptsEnvSetLeaf),
  }),
  init: () => import("./init.ts").then((m) => m.scriptsInitLeaf),
  link: () => import("./link.ts").then((m) => m.scriptsLinkLeaf),
  list: () => import("./list.ts").then((m) => m.scriptsListLeaf),
  show: () => import("./show.ts").then((m) => m.scriptsShowLeaf),
  stats: () => import("./stats.ts").then((m) => m.scriptsStatsLeaf),
});

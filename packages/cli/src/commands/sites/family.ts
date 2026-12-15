import { group } from "@/root/tree.ts";

const domains = group("Manage custom domains for a site.", {
  add: () => import("./domains/add.ts").then((m) => m.sitesDomainsAddLeaf),
  ssl: () => import("./domains/ssl.ts").then((m) => m.sitesDomainsSslLeaf),
  list: () => import("./domains/list.ts").then((m) => m.sitesDomainsListLeaf),
  remove: () =>
    import("./domains/remove.ts").then((m) => m.sitesDomainsRemoveLeaf),
});

/** `bunny sites`: static site hosting on a storage zone and a pull zone. */
export const family = group(
  "Host static sites (preview).",
  {
    create: () => import("./create.ts").then((m) => m.sitesCreateLeaf),
    list: () => import("./list.ts").then((m) => m.sitesListLeaf),
    show: () => import("./show.ts").then((m) => m.sitesShowLeaf),
    open: () => import("./open.ts").then((m) => m.sitesOpenLeaf),
    deploy: () => import("./deploy.ts").then((m) => m.sitesDeployLeaf),
    deployments: group(
      "Manage a site's deploys; list, publish (roll back), prune, delete.",
      {
        list: () =>
          import("./deployments/list.ts").then(
            (m) => m.sitesDeploymentsListLeaf,
          ),
        publish: () =>
          import("./deployments/publish.ts").then(
            (m) => m.sitesDeploymentsPublishLeaf,
          ),
        prune: () =>
          import("./deployments/prune.ts").then(
            (m) => m.sitesDeploymentsPruneLeaf,
          ),
        delete: () =>
          import("./deployments/delete.ts").then(
            (m) => m.sitesDeploymentsDeleteLeaf,
          ),
      },
    ),
    // `hostnames` is the hidden older name: group aliases stay out of help.
    domains: { ...domains, aliases: ["hostnames"] },
    ssl: () => import("./ssl.ts").then((m) => m.sitesSslLeaf),
    ci: group("Set up CI deployments for a site.", {
      init: () => import("./ci/init.ts").then((m) => m.sitesCiInitLeaf),
    }),
    link: () => import("./link.ts").then((m) => m.sitesLinkLeaf),
    unlink: () => import("./unlink.ts").then((m) => m.sitesUnlinkLeaf),
    delete: () => import("./delete.ts").then((m) => m.sitesDeleteLeaf),
    migrate: () => import("./migrate.ts").then((m) => m.sitesMigrateLeaf),
  },
  {
    epilogue:
      "Sites is a starting point: it sets up a pull zone, storage zone, and edge rules for you. If you already manage those yourself, or want more control, eject and manage them directly.",
  },
);

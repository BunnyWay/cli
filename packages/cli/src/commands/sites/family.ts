import { group } from "@/root/tree.ts";
import { previewed } from "./runtime.ts";

const domains = group("Manage custom domains for a site.", {
  add: previewed(() =>
    import("./domains/add.ts").then((m) => m.sitesDomainsAddLeaf),
  ),
  ssl: previewed(() =>
    import("./domains/ssl.ts").then((m) => m.sitesDomainsSslLeaf),
  ),
  list: previewed(() =>
    import("./domains/list.ts").then((m) => m.sitesDomainsListLeaf),
  ),
  remove: previewed(() =>
    import("./domains/remove.ts").then((m) => m.sitesDomainsRemoveLeaf),
  ),
});

/** `bunny sites`: static site hosting on a storage zone and a pull zone. */
export const family = group(
  "Host static sites (preview).",
  {
    create: previewed(() =>
      import("./create.ts").then((m) => m.sitesCreateLeaf),
    ),
    list: previewed(() => import("./list.ts").then((m) => m.sitesListLeaf)),
    show: previewed(() => import("./show.ts").then((m) => m.sitesShowLeaf)),
    open: previewed(() => import("./open.ts").then((m) => m.sitesOpenLeaf)),
    deploy: previewed(() =>
      import("./deploy.ts").then((m) => m.sitesDeployLeaf),
    ),
    deployments: group(
      "Manage a site's deploys; list, publish (roll back), prune, delete.",
      {
        list: previewed(() =>
          import("./deployments/list.ts").then(
            (m) => m.sitesDeploymentsListLeaf,
          ),
        ),
        publish: previewed(() =>
          import("./deployments/publish.ts").then(
            (m) => m.sitesDeploymentsPublishLeaf,
          ),
        ),
        prune: previewed(() =>
          import("./deployments/prune.ts").then(
            (m) => m.sitesDeploymentsPruneLeaf,
          ),
        ),
        delete: previewed(() =>
          import("./deployments/delete.ts").then(
            (m) => m.sitesDeploymentsDeleteLeaf,
          ),
        ),
      },
    ),
    // `hostnames` is the hidden older name: group aliases stay out of help.
    domains: { ...domains, aliases: ["hostnames"] },
    ssl: previewed(() => import("./ssl.ts").then((m) => m.sitesSslLeaf)),
    ci: group("Set up CI deployments for a site.", {
      init: previewed(() =>
        import("./ci/init.ts").then((m) => m.sitesCiInitLeaf),
      ),
    }),
    link: previewed(() => import("./link.ts").then((m) => m.sitesLinkLeaf)),
    unlink: previewed(() =>
      import("./unlink.ts").then((m) => m.sitesUnlinkLeaf),
    ),
    delete: previewed(() =>
      import("./delete.ts").then((m) => m.sitesDeleteLeaf),
    ),
    migrate: previewed(() =>
      import("./migrate.ts").then((m) => m.sitesMigrateLeaf),
    ),
  },
  {
    epilogue:
      "Sites is a starting point: it sets up a pull zone, storage zone, and edge rules for you. If you already manage those yourself, or want more control, eject and manage them directly.",
  },
);

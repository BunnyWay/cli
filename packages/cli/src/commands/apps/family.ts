import { Effect } from "effect";
import { logger } from "@/core/logger.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { type Group, group, isGroup, type Loader } from "@/root/tree.ts";

const PREVIEW =
  "The `bunny apps` commands are in Public Preview and may change. Report feedback and bugs at https://github.com/BunnyWay/cli/issues";

const withNotice =
  (load: Loader): Loader =>
  () =>
    load().then(
      (leaf): NativeLeaf => ({
        ...leaf,
        run: (path, args, globals) =>
          Effect.zipRight(
            Effect.sync(() => {
              if (globals.output !== "json") logger.info(PREVIEW);
            }),
            leaf.run(path, args, globals),
          ),
      }),
    );

/** Every leaf first says the family is in preview, except under JSON. */
const previewed = (node: Group): Group => ({
  ...node,
  commands: Object.fromEntries(
    Object.entries(node.commands).map(([key, entry]) => [
      key,
      isGroup(entry) ? previewed(entry) : withNotice(entry),
    ]),
  ),
  ...(node.default ? { default: withNotice(node.default) } : {}),
});

const listRegistries = () =>
  import("./registries/list.ts").then((m) => m.registriesListLeaf);

export const family = previewed(
  group("Deploy container apps (preview).", {
    delete: () => import("./delete.ts").then((m) => m.appsDeleteLeaf),
    deploy: () => import("./deploy.ts").then((m) => m.appsDeployLeaf),
    endpoints: group("Manage app endpoints.", {
      list: () =>
        import("./endpoints/list.ts").then((m) => m.appsEndpointsListLeaf),
      add: () =>
        import("./endpoints/add.ts").then((m) => m.appsEndpointsAddLeaf),
      remove: () =>
        import("./endpoints/remove.ts").then((m) => m.appsEndpointsRemoveLeaf),
    }),
    env: group("Manage environment variables.", {
      list: () => import("./env/list.ts").then((m) => m.appsEnvListLeaf),
      set: () => import("./env/set.ts").then((m) => m.appsEnvSetLeaf),
      remove: () => import("./env/remove.ts").then((m) => m.appsEnvRemoveLeaf),
      pull: () => import("./env/pull.ts").then((m) => m.appsEnvPullLeaf),
      push: () => import("./env/push.ts").then((m) => m.appsEnvPushLeaf),
    }),
    console: () => import("./console.ts").then((m) => m.appsConsoleLeaf),
    init: () => import("./init.ts").then((m) => m.appsInitLeaf),
    link: () => import("./link.ts").then((m) => m.appsLinkLeaf),
    list: () => import("./list.ts").then((m) => m.appsListLeaf),
    pull: () => import("./pull.ts").then((m) => m.appsPullLeaf),
    push: () => import("./push.ts").then((m) => m.appsPushLeaf),
    regions: group("Manage app regions.", {
      list: () =>
        import("./regions/list.ts").then((m) => m.appsRegionsListLeaf),
      show: () =>
        import("./regions/show.ts").then((m) => m.appsRegionsShowLeaf),
      set: () => import("./regions/set.ts").then((m) => m.appsRegionsSetLeaf),
    }),
    registries: group(
      "Manage container registries.",
      {
        list: listRegistries,
        add: () =>
          import("./registries/add.ts").then((m) => m.registriesAddLeaf),
        remove: () =>
          import("./registries/remove.ts").then((m) => m.registriesRemoveLeaf),
        update: () =>
          import("./registries/update.ts").then((m) => m.registriesUpdateLeaf),
      },
      { hidden: true, default: listRegistries },
    ),
    restart: () => import("./restart.ts").then((m) => m.appsRestartLeaf),
    scale: () => import("./scale.ts").then((m) => m.appsScaleLeaf),
    show: () => import("./show.ts").then((m) => m.appsShowLeaf),
    undeploy: () => import("./undeploy.ts").then((m) => m.appsUndeployLeaf),
    unlink: () => import("./unlink.ts").then((m) => m.appsUnlinkLeaf),
    volumes: group("Manage app volumes.", {
      list: () =>
        import("./volumes/list.ts").then((m) => m.appsVolumesListLeaf),
      remove: () =>
        import("./volumes/remove.ts").then((m) => m.appsVolumesRemoveLeaf),
    }),
  }),
);

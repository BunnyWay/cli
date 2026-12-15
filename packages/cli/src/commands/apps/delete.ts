import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { deleteApp } from "./api.ts";
import { APP_MANIFEST, type AppManifest } from "./constants.ts";
import { apps, confirmed, ID_DESCRIBE, linkedApp } from "./shared.ts";

export const appsDeleteLeaf = toLeaf(
  apps.native<{ id?: string; force?: boolean }>()({
    command: "delete",
    describe: "Delete an app.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const yes = yield* confirmed(
          args,
          "Are you sure you want to delete this app? This cannot be undone.",
        );
        return yes ? appId : Declined;
      }),
    program: (appId) =>
      Effect.gen(function* () {
        yield* Progress.step("Deleting app...")(deleteApp(appId));
        // A manifest left pointing at the deleted app would make the next deploy patch an app that is gone.
        yield* fromLegacy(() => {
          if (loadManifest<AppManifest>(APP_MANIFEST).id === appId) {
            removeManifest(APP_MANIFEST);
          }
        });
        return appId;
      }),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("App deleted.")),
    json: (appId) => ({ id: appId, deleted: true }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);

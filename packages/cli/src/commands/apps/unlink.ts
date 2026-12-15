import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { APP_MANIFEST, type AppManifest } from "./constants.ts";
import { apps, confirmed } from "./shared.ts";

type Unlinked =
  | { readonly unlinked: false; readonly reason: "no-manifest" }
  | { readonly unlinked: true; readonly appId: string };

export const appsUnlinkLeaf = toLeaf(
  apps.native<{ force?: boolean }>()({
    command: "unlink",
    describe: `Remove .bunny/${APP_MANIFEST}, unlinking this directory.`,
    prepare: (args) =>
      Effect.gen(function* () {
        const existing = yield* fromLegacy(() =>
          loadManifest<AppManifest>(APP_MANIFEST),
        );
        if (!existing.id) return undefined;
        if (!(yield* confirmed(args, `Unlink from ${existing.id}?`)))
          return Declined;
        return existing.id;
      }),
    program: (appId: string | undefined) =>
      appId === undefined
        ? Effect.succeed<Unlinked>({ unlinked: false, reason: "no-manifest" })
        : Effect.as(
            fromLegacy(() => removeManifest(APP_MANIFEST)),
            { unlinked: true, appId } as Unlinked,
          ),
    render: (result) =>
      Effect.flatMap(Output, (output) =>
        result.unlinked
          ? output.success("Unlinked.")
          : output.log(
              `Nothing to unlink: no .bunny/${APP_MANIFEST} in this tree.`,
            ),
      ),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);

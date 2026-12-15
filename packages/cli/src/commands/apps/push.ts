import { flag } from "@/core/cli-spec/spec.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { toLeaf } from "@/root/native.ts";
import { apps } from "./shared.ts";

// Kept hidden so old scripts get a clear explanation instead of an unknown-command suggestion to run `pull`.
export const appsPushLeaf = toLeaf(
  apps.nativeFlow()({
    command: "push",
    describe: "Removed: settings now have their own commands.",
    run: () =>
      new LegacyFailure({
        message:
          "`bunny apps push` was removed. bunny.jsonc settings are no longer applied to a running app, so nothing was changed.",
        hint: "Use `bunny apps scale`, `bunny apps regions set`, `bunny apps endpoints`, `bunny apps volumes` or `bunny apps env` to change a setting, and `bunny apps deploy` to update images.",
      }),
    json: () => null,
    errors: {},
  }),
  {
    hidden: true,
    flags: {
      force: { ...flag.boolean("force", "", { alias: "f" }), hidden: true },
      dryRun: { ...flag.boolean("dry-run", ""), hidden: true },
      allowSplitVolumes: {
        ...flag.boolean("allow-split-volumes", ""),
        hidden: true,
      },
      id: { ...flag.string("id", ""), hidden: true },
    },
  },
);

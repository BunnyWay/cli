import { Effect } from "effect";
import {
  authCommands,
  CANCELLED,
  cancelled,
  exitUnlessDone,
} from "@/commands/auth/shared.ts";
import { deleteProfile, requireProfile } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

export const authLogoutLeaf = toLeaf(
  authCommands.nativeFlow<{ force?: boolean }>()({
    command: "logout",
    describe: "Remove a stored authentication profile.",
    examples: [
      ["$0 logout", "Log out of the default profile"],
      ["$0 logout --profile staging", "Log out of a named profile"],
      ["$0 logout --force", "Skip the confirmation prompt"],
    ],
    run: ({ profile, force }) =>
      Effect.gen(function* () {
        yield* fromLegacy(() => requireProfile(profile));
        const output = yield* Output;
        yield* output.info(`Logging out of profile "${profile}".`);
        if (!(yield* gateUnlessForced(force, "Are you sure?")))
          return yield* cancelled("Logout cancelled.");
        deleteProfile(profile);
        yield* output.success(`Profile "${profile}" removed.`);
        return { profile, removed: true };
      }),
    json: (result) => (result === CANCELLED ? { cancelled: true } : result),
    exitCode: exitUnlessDone,
    errors: {},
  }),
  { flags: { force: flag.boolean("force", "Skip confirmation") } },
);

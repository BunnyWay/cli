import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { removeVolume } from "../api.ts";
import { apps, confirmed, ID_DESCRIBE, linkedApp } from "../shared.ts";

interface RemoveArgs {
  volumeId?: string;
  id?: string;
  force?: boolean;
}

export const appsVolumesRemoveLeaf = toLeaf(
  apps.native<RemoveArgs>()({
    command: "remove <volume-id>",
    describe: "Remove a volume.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const yes = yield* confirmed(
          args,
          "Remove this volume? All data will be lost.",
        );
        return yes ? { appId, volumeId: args.volumeId ?? "" } : Declined;
      }),
    program: ({ appId, volumeId }) =>
      Effect.as(
        Progress.step("Removing volume...")(removeVolume(appId, volumeId)),
        volumeId,
      ),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("Volume removed.")),
    json: (volumeId) => ({ volumeId, removed: true }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      volumeId: {
        ...positional.string("volume-id", "Volume ID"),
        required: true,
      },
    },
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);

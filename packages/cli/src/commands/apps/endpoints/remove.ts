import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { removeEndpoint } from "../api.ts";
import { apps, confirmed, ID_DESCRIBE, linkedApp } from "../shared.ts";

interface RemoveArgs {
  endpointId?: string;
  id?: string;
  force?: boolean;
}

export const appsEndpointsRemoveLeaf = toLeaf(
  apps.native<RemoveArgs>()({
    command: "remove <endpoint-id>",
    describe: "Remove an endpoint.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const yes = yield* confirmed(args, "Remove this endpoint?");
        return yes ? { appId, endpointId: args.endpointId ?? "" } : Declined;
      }),
    program: ({ appId, endpointId }) =>
      Effect.as(
        Progress.step("Removing endpoint...")(
          removeEndpoint(appId, endpointId),
        ),
        endpointId,
      ),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("Endpoint removed.")),
    json: (endpointId) => ({ endpointId, removed: true }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      endpointId: {
        ...positional.string("endpoint-id", "Endpoint ID"),
        required: true,
      },
    },
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);

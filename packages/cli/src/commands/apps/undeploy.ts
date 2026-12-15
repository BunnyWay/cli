import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { undeployApp } from "./api.ts";
import { apps, confirmed, ID_DESCRIBE, linkedApp } from "./shared.ts";

export const appsUndeployLeaf = toLeaf(
  apps.native<{ id?: string; force?: boolean }>()({
    command: "undeploy",
    describe: "Undeploy an app.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const yes = yield* confirmed(
          args,
          "Are you sure you want to undeploy this app?",
        );
        return yes ? appId : Declined;
      }),
    program: (appId) =>
      Effect.as(Progress.step("Undeploying app...")(undeployApp(appId)), appId),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("App undeployed.")),
    json: (appId) => ({ id: appId, undeployed: true }),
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

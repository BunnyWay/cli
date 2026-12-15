import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { restartApp } from "./api.ts";
import { apps, ID_DESCRIBE, linkedApp } from "./shared.ts";

export const appsRestartLeaf = toLeaf(
  apps.native<{ id?: string }>()({
    command: "restart",
    describe: "Restart an app.",
    prepare: (args) => linkedApp(args.id),
    program: (appId) =>
      Effect.as(Progress.step("Restarting app...")(restartApp(appId)), appId),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("App restarted.")),
    json: (appId) => ({ id: appId, restarted: true }),
    jsonStyle: "compact",
    errors: {},
  }),
  { flags: { id: flag.string("id", ID_DESCRIBE) } },
);

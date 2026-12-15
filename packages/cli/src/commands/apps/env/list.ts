import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { apps, linkedApp } from "../shared.ts";
import { containerEnv, ENV_FLAGS } from "./container.ts";

export const appsEnvListLeaf = toLeaf(
  apps.native<{ id?: string; container?: string }>()({
    command: "list",
    aliases: ["ls"],
    describe: "List environment variables.",
    prepare: (args) =>
      Effect.map(linkedApp(args.id), (appId) => ({
        appId,
        container: args.container,
      })),
    program: ({ appId, container }) =>
      Effect.map(
        Progress.step("Fetching environment variables...")(
          containerEnv(appId, container),
        ),
        ({ vars }) => vars,
      ),
    render: (vars, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (vars.length === 0)
          return yield* output.info("No environment variables set.");
        yield* output.log(
          formatTable(
            ["Name", "Value"],
            vars.map((v) => [v.name, v.value ?? ""]),
            args.output,
          ),
        );
      }),
    json: (vars) => vars,
    errors: {},
  }),
  { flags: ENV_FLAGS },
);

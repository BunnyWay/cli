import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { appsScale } from "@/tools/apps/index.ts";
import { apps, invoke, linkedApp, splitVolumeHint } from "./shared.ts";

interface ScaleArgs {
  id?: string;
  min?: number;
  max?: number;
  allowSplitVolumes?: boolean;
}

export const appsScaleLeaf = toLeaf(
  apps.native<ScaleArgs>()({
    command: "scale",
    describe: "Set the minimum and maximum instances for an app.",
    examples: [
      ["$0 apps scale --min 1 --max 3", "Run between 1 and 3 instances"],
      ["$0 apps scale --max 5", "Raise the maximum, keep the minimum"],
    ],
    prepare: (args) => Effect.map(linkedApp(args.id), (app) => ({ args, app })),
    program: ({ args, app }) =>
      invoke(
        args,
        appsScale,
        {
          app,
          min: args.min,
          max: args.max,
          allowSplitVolumes: args.allowSplitVolumes,
        },
        "Updating scaling...",
        splitVolumeHint,
      ),
    render: (result, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.success("Scaling updated.");
        yield* output.log(
          formatKeyValue(
            [
              { key: "Min", value: String(result.min) },
              { key: "Max", value: String(result.max) },
            ],
            args.output,
          ),
        );
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    flags: {
      id: flag.string("id", "App ID (defaults to the linked app)"),
      min: flag.number("min", "Minimum instances"),
      max: flag.number("max", "Maximum instances"),
      allowSplitVolumes: flag.boolean(
        "allow-split-volumes",
        "Allow a volume to be split across regions or instances",
      ),
    },
  },
);

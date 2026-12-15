import { Effect } from "effect";
import { flag, list } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { appsRegionsSet } from "@/tools/apps/index.ts";
import { apps, invoke, linkedApp, splitVolumeHint } from "../shared.ts";

interface SetArgs {
  regions?: ReadonlyArray<string>;
  required?: ReadonlyArray<string>;
  id?: string;
  allowSplitVolumes?: boolean;
}

export const appsRegionsSetLeaf = toLeaf(
  apps.native<SetArgs>()({
    command: "set <regions..>",
    describe: "Set the regions an app runs in.",
    examples: [
      ["$0 apps regions set DE UK", "Always run in DE and UK"],
      [
        "$0 apps regions set DE UK NY --required DE",
        "Allow three regions, always run in DE",
      ],
    ],
    prepare: (args) => Effect.map(linkedApp(args.id), (app) => ({ args, app })),
    program: ({ args, app }) =>
      invoke(
        args,
        appsRegionsSet,
        {
          app,
          regions: [...(args.regions ?? [])],
          required: args.required ? [...args.required] : undefined,
          allowSplitVolumes: args.allowSplitVolumes,
        },
        "Updating regions...",
        splitVolumeHint,
      ),
    render: (result, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.success("Regions updated.");
        yield* output.log(
          formatKeyValue(
            [
              {
                key: "Allowed Regions",
                value: result.allowedRegionIds?.join(", ") || "None",
              },
              {
                key: "Required Regions",
                value: result.requiredRegionIds?.join(", ") || "None",
              },
            ],
            args.output,
          ),
        );
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      regions: {
        ...list.positional(
          "regions",
          "Allowed region IDs (see `bunny apps regions list`)",
        ),
        required: true,
      },
    },
    flags: {
      required: list.flag(
        "required",
        "Regions that must always run (defaults to all allowed); repeat or comma separate",
      ),
      allowSplitVolumes: flag.boolean(
        "allow-split-volumes",
        "Allow a volume to be split across regions or instances",
      ),
      id: flag.string("id", "App ID (defaults to the linked app)"),
    },
  },
);

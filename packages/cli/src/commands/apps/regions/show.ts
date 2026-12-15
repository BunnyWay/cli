import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { getRegionSettings } from "../api.ts";
import { apps, ID_DESCRIBE, linkedApp } from "../shared.ts";

export const appsRegionsShowLeaf = toLeaf(
  apps.native<{ id?: string }>()({
    command: "show",
    describe: "Show region settings for an app.",
    prepare: (args) => linkedApp(args.id),
    program: (appId) =>
      Progress.step("Fetching region settings...")(getRegionSettings(appId)),
    render: (data, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const entries = [
          {
            key: "Allowed Regions",
            value: data?.allowedRegionIds?.join(", ") || "None",
          },
          {
            key: "Required Regions",
            value: data?.requiredRegionIds?.join(", ") || "None",
          },
        ];
        if (data?.maxAllowedRegions != null) {
          entries.push({
            key: "Max Allowed Regions",
            value: String(data.maxAllowedRegions),
          });
        }
        yield* output.log(formatKeyValue(entries, args.output));
      }),
    json: (data) => data ?? null,
    errors: {},
  }),
  { flags: { id: flag.string("id", ID_DESCRIBE) } },
);

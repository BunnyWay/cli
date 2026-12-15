import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { listVolumes } from "../api.ts";
import { apps, ID_DESCRIBE, linkedApp } from "../shared.ts";

export const appsVolumesListLeaf = toLeaf(
  apps.native<{ id?: string }>()({
    command: "list",
    aliases: ["ls"],
    describe: "List volumes.",
    prepare: (args) => linkedApp(args.id),
    program: (appId) =>
      Progress.step("Fetching volumes...")(listVolumes(appId)),
    render: (volumes, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (volumes.length === 0)
          return yield* output.info("No volumes found.");
        const rows = volumes.map((v) => [
          v.name ?? "",
          v.id ?? "",
          `${v.size ?? 0} GB`,
          `${v.totalUsage?.toFixed(1) ?? 0} GB`,
          String(v.attachedInstancesCount ?? 0),
        ]);
        yield* output.log(
          formatTable(
            ["Name", "ID", "Size", "Usage", "Attached"],
            rows,
            args.output,
          ),
        );
      }),
    json: (volumes) => volumes,
    errors: {},
  }),
  { flags: { id: flag.string("id", ID_DESCRIBE) } },
);

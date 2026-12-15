import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { listRegions } from "../api.ts";
import { apps } from "../shared.ts";

export const appsRegionsListLeaf = toLeaf(
  apps.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List available regions.",
    prepare: () => Effect.succeed({}),
    program: () => Progress.step("Fetching regions...")(listRegions()),
    render: (regions, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (regions.length === 0)
          return yield* output.info("No regions available.");
        const rows = regions.map((r) => [
          r.id ?? "",
          r.name ?? "",
          r.group ?? "",
          r.hasAnycastSupport ? "Yes" : "No",
          r.hasCapacity ? "Yes" : "No",
        ]);
        yield* output.log(
          formatTable(
            ["ID", "Name", "Group", "Anycast", "Capacity"],
            rows,
            args.output,
          ),
        );
      }),
    json: (regions) => regions,
    errors: {},
  }),
);

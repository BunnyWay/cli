import { Effect } from "effect";
import { STORAGE_REGIONS } from "@/commands/storage/constants.ts";
import { stream } from "@/commands/stream/effect.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import {
  MAIN_REGION,
  REGION_CODES,
  SUGGESTED_REPLICATION_REGIONS,
} from "@/tools/stream/index.ts";

/** Stream libraries store in the same regions as Storage, so the names come from its catalog. */
export function regionName(code: string): string {
  return STORAGE_REGIONS.find((region) => region.code === code)?.name ?? code;
}

export const streamRegionsCommand = stream.nativeFlow()({
  command: "regions",
  describe: "List the regions a video library can replicate to.",
  examples: [["$0 stream regions", "List every Stream region"]],
  run: ({ output }) =>
    Effect.gen(function* () {
      const regions = REGION_CODES.map((code) => ({
        code,
        name: regionName(code),
        main: code === MAIN_REGION,
        suggested: SUGGESTED_REPLICATION_REGIONS.includes(code),
      }));
      if (output === "json") return regions;

      const out = yield* Output;
      yield* out.log(
        formatTable(
          ["Code", "Name", "Role", "Suggested"],
          regions.map((region) => [
            region.code,
            region.name,
            region.main ? "main" : "replication",
            region.suggested ? "yes" : "no",
          ]),
          output,
        ),
      );
      yield* out.dim(
        `${MAIN_REGION} is the fixed main region. Pick replicas with \`bunny stream libraries create --replication-regions\`, or add them later with \`libraries update --add-replication-regions\`. Replicas can't be removed once added.`,
      );
      return regions;
    }),
  json: (regions) => regions,
  errors: {},
});

export const streamRegionsLeaf = toLeaf(streamRegionsCommand);

import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { storage } from "./commands.ts";
import {
  allRegions,
  mainRegionChoices,
  regionTierNote,
  replicationChoices,
  ZONE_TIER_CHOICES,
  type ZoneTierChoice,
} from "./constants.ts";
import { fetchStorageRegions } from "./regions-api.ts";

interface RegionsArgs {
  tier?: ZoneTierChoice;
  s3?: boolean;
}

/** `bunny storage regions`: the live region list, scoped to a tier and S3 when asked. */
export const storageRegionsLeaf = toLeaf(
  storage.native<RegionsArgs>()({
    command: "regions",
    describe: "List available storage regions.",
    examples: [
      ["$0 storage regions", "List every storage region"],
      [
        "$0 storage regions --tier ssd",
        "List regions an Edge (SSD) zone can use",
      ],
      ["$0 storage regions --tier hdd --s3", "List regions an S3 zone can use"],
    ],
    prepare: (args) =>
      Effect.succeed({
        scoped: args.tier !== undefined || args.s3 !== undefined,
        scope: { tier: args.tier, s3: args.s3 },
      }),
    program: ({ scoped, scope }) =>
      Effect.map(fetchStorageRegions, (rows) => {
        const main = new Set(mainRegionChoices(rows, scope).map((r) => r.code));
        const replica = new Set(
          replicationChoices(rows, undefined, scope).map((r) => r.code),
        );
        const regions = allRegions(rows).filter(
          (r) => !scoped || main.has(r.code) || replica.has(r.code),
        );
        return {
          scoped,
          regions: regions.map((region) => ({
            ...region,
            main: main.has(region.code),
            replication: replica.has(region.code),
            note: regionTierNote(rows, region.code),
          })),
        };
      }),
    render: ({ scoped, regions }, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(
          formatTable(
            ["Code", "Name", "Main", "Replication", "Notes"],
            regions.map((region) => [
              region.code,
              region.name,
              region.main ? "yes" : "no",
              region.replication ? "yes" : "no",
              region.note,
            ]),
            args.output,
          ),
        );
        if (!scoped) {
          yield* output.dim(
            "Main and Replication are for Standard (HDD) zones; Edge (SSD) zones add replication-only regions.",
          );
          yield* output.dim("Scope the list with --tier hdd|ssd and --s3.");
        }
      }),
    json: ({ regions }) =>
      regions.map(({ code, name, main, replication }) => ({
        code,
        name,
        main,
        replication,
      })),
    errors: {},
  }),
  {
    flags: {
      tier: {
        ...flag.string("tier", "Only show regions available to this zone tier"),
        choices: ZONE_TIER_CHOICES,
      },
      s3: flag.boolean(
        "s3",
        "Only show regions available to S3-compatible zones",
      ),
    },
  },
);

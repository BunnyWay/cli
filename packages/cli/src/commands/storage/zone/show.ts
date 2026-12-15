import { Effect } from "effect";
import { toSafeStorageZone } from "@/commands/storage/api.ts";
import { storage } from "@/commands/storage/commands.ts";
import { isS3Enabled } from "@/commands/storage/s3.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { zoneDetailRows } from "./details.ts";

interface ShowArgs {
  zone?: string;
}

/** `bunny storage zones show [zone]`: by name or ID, else the linked zone, else a picker. */
export const storageZoneShowLeaf = toLeaf(
  storage.native<ShowArgs>()({
    command: "show [zone]",
    describe: "Show details for a storage zone.",
    examples: [
      ["$0 storage zones show my-zone", "Show zone details"],
      ["$0 storage zones show my-zone --output json", "JSON output"],
    ],
    prepare: (args) =>
      resolveZone(args.zone, { output: args.output, offerLink: true }),
    program: (zone) => Effect.succeed(zone),
    render: (zone, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.log(formatKeyValue(zoneDetailRows(zone), args.output));
        if (isS3Enabled(zone)) {
          yield* output.dim(
            `Run "bunny storage zones credentials ${zone.Name}" for S3 keys.`,
          );
        }
      }),
    json: toSafeStorageZone,
    errors: {},
  }),
  {
    positionals: { zone: positional.string("zone", "Storage zone name or ID") },
  },
);

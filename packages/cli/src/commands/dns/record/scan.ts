import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { dns } from "../effect.ts";
import { selectZone } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";
import { discoverImportableRecords } from "./scan-records.ts";
import {
  allFailed,
  reviewAndApply,
  type WriteRecordsResult,
  writeDocument,
} from "./write.ts";

interface ScanArgs {
  readonly domain?: string;
  readonly yes?: boolean;
}

/** `bunny dns records scan`: discover the records a domain already serves elsewhere and import them. */
export const recordScanLeaf = toLeaf(
  dns.nativeFlow<ScanArgs>()({
    command: "scan [domain]",
    describe: "Scan for a domain's existing DNS records and import them.",
    examples: [
      [
        "$0 dns records scan example.com",
        "Discover and import existing records",
      ],
      ["$0 dns records scan example.com --yes", "Import without confirming"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const scan = discoverImportableRecords(args, zone);
        const records = yield* args.output === "text"
          ? Progress.step("Scanning for existing DNS records...")(scan)
          : scan;
        if (records.length === 0) {
          if (args.output !== "json") {
            const output = yield* Output;
            yield* output.info(`No new records discovered for ${zone.Domain}.`);
          }
          return { applied: [], failures: [] } as WriteRecordsResult;
        }
        return yield* reviewAndApply({
          zone,
          records,
          output: args.output,
          selectMessage: `Found ${records.length} existing record(s) for ${zone.Domain}. Select which to import:`,
          spinnerLabel: "Importing records...",
          successFor: (n) => `Imported ${n} record(s) into ${zone.Domain}.`,
          ...(args.yes === undefined ? {} : { assumeYes: args.yes }),
        });
      }),
    json: (result) => writeDocument(result),
    exitCode: (result) => (allFailed(result) ? 1 : 0),
    errors: {},
  }),
  {
    positionals: { domain: DOMAIN_POSITIONAL },
    flags: {
      yes: flag.boolean("yes", "Skip the import confirmation", { alias: "y" }),
    },
  },
);

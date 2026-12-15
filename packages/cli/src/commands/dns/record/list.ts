import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { dns } from "../effect.ts";
import {
  formatRecordValue,
  recordName,
  recordTypeLabel,
} from "../record-types.ts";
import { selectZone } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface ListArgs {
  readonly domain?: string;
}

/** `bunny dns records list`: a zone's records, by name. */
export const recordListLeaf = toLeaf(
  dns.nativeFlow<ListArgs>()({
    command: "list [domain]",
    aliases: ["ls"],
    describe: "List the records within a zone.",
    examples: [
      ["$0 dns records list example.com", "List records in a zone"],
      ["$0 dns records list example.com --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const records = [...(zone.Records ?? [])].sort((a, b) =>
          recordName(a.Name).localeCompare(recordName(b.Name)),
        );
        if (args.output === "json") return records;

        const output = yield* Output;
        if (records.length === 0) {
          yield* output.info(`No records found in ${zone.Domain}.`);
          return records;
        }
        yield* output.log(
          formatTable(
            ["ID", "Name", "Type", "Value", "TTL"],
            records.map((record) => [
              String(record.Id ?? ""),
              recordName(record.Name),
              recordTypeLabel(record.Type),
              formatRecordValue(record),
              String(record.Ttl ?? ""),
            ]),
            args.output,
          ),
        );
        return records;
      }),
    json: (records) => records,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL } },
);

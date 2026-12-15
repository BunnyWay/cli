import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { deleteRecord } from "../api.ts";
import { confirmWrite } from "../confirm.ts";
import { dns } from "../effect.ts";
import {
  formatRecordValue,
  recordName,
  recordTypeLabel,
} from "../record-types.ts";
import { selectRecord, selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL, FORCE_FLAG } from "../specs.ts";

interface RemoveArgs {
  readonly domain?: string;
  readonly id?: number;
  readonly force?: boolean;
}

/** `bunny dns records remove`: one record, after a confirmation. */
export const recordRemoveLeaf = toLeaf(
  dns.nativeFlow<RemoveArgs>()({
    command: "remove [domain] [id]",
    aliases: ["rm"],
    describe:
      "Remove a DNS record from a zone (prompts when args are omitted).",
    examples: [
      ["$0 dns records remove example.com 123", "Remove a record by ID"],
      ["$0 dns records remove example.com 123 --force", "Skip confirmation"],
      ["$0 dns records remove", "Pick a zone and record interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const record = yield* selectRecord(
          zone,
          args.id,
          "remove",
          args.output,
        );
        const output = yield* Output;
        const label = `${recordTypeLabel(record.Type)} ${recordName(record.Name)} → ${formatRecordValue(record)}`;
        if (!(yield* confirmWrite(args, `Remove ${label}?`))) {
          yield* output.log("Cancelled.");
          return { zoneId: zone.Id, id: record.Id, removed: false };
        }
        yield* Progress.step("Removing record...")(
          deleteRecord(zoneId(zone), record.Id as number),
        );
        if (args.output !== "json")
          yield* output.success(
            `Removed record ${record.Id} from ${zone.Domain}.`,
          );
        return { zoneId: zone.Id, id: record.Id, removed: true };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: DOMAIN_POSITIONAL,
      id: positional.number("id", "Record ID"),
    },
    flags: { force: FORCE_FLAG },
  },
);

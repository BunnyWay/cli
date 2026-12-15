import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { deleteZone } from "../api.ts";
import { confirmWrite } from "../confirm.ts";
import { dns } from "../effect.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL, FORCE_FLAG } from "../specs.ts";

interface DeleteArgs {
  readonly domain?: string;
  readonly force?: boolean;
}

/** `bunny dns zones delete`: a zone and every record in it, after a confirmation. */
export const zoneDeleteLeaf = toLeaf(
  dns.nativeFlow<DeleteArgs>()({
    command: "delete [domain]",
    aliases: ["remove", "rm"],
    describe: "Delete a DNS zone and all of its records.",
    examples: [
      ["$0 dns zones delete example.com", "Delete a zone"],
      ["$0 dns zones delete example.com --force", "Skip confirmation"],
      ["$0 dns zones delete", "Pick a zone interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, { output: args.output });
        const output = yield* Output;
        const confirmed = yield* confirmWrite(
          args,
          `Delete zone ${zone.Domain} and all ${(zone.Records ?? []).length} record(s)?`,
        );
        if (!confirmed) {
          yield* output.log("Cancelled.");
          return { id: zone.Id, domain: zone.Domain, removed: false };
        }
        yield* Progress.step("Deleting zone...")(deleteZone(zoneId(zone)));
        if (args.output !== "json")
          yield* output.success(`Deleted DNS zone ${zone.Domain}.`);
        return { id: zone.Id, domain: zone.Domain, removed: true };
      }),
    json: (result) => result,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL }, flags: { force: FORCE_FLAG } },
);

import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { disableDnssec } from "../../api.ts";
import { confirmWrite } from "../../confirm.ts";
import { dns } from "../../effect.ts";
import { selectZone, zoneId } from "../../select.ts";
import { DOMAIN_POSITIONAL, FORCE_FLAG } from "../../specs.ts";

interface DisableArgs {
  readonly domain?: string;
  readonly force?: boolean;
}

/** `bunny dns zones dnssec disable`: turn DNSSEC off, after a confirmation. */
export const dnssecDisableLeaf = toLeaf(
  dns.nativeFlow<DisableArgs>()({
    command: "disable [domain]",
    describe: "Disable DNSSEC for a zone.",
    examples: [
      ["$0 dns zones dnssec disable example.com", "Disable DNSSEC"],
      ["$0 dns zones dnssec disable example.com --force", "Skip confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const output = yield* Output;
        if (
          !(yield* confirmWrite(args, `Disable DNSSEC for ${zone.Domain}?`))
        ) {
          yield* output.log("Cancelled.");
          return { id: zone.Id, domain: zone.Domain, dnssec: true };
        }
        yield* Progress.step("Disabling DNSSEC...")(
          disableDnssec(zoneId(zone)),
        );
        if (args.output !== "json")
          yield* output.warn(
            `DNSSEC disabled for ${zone.Domain}. Remove the DS record at your registrar.`,
          );
        return { id: zone.Id, domain: zone.Domain, dnssec: false };
      }),
    json: (result) => result,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL }, flags: { force: FORCE_FLAG } },
);

import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { enableDnssec } from "../../api.ts";
import { dns } from "../../effect.ts";
import { selectZone, zoneId } from "../../select.ts";
import { DOMAIN_POSITIONAL } from "../../specs.ts";

interface EnableArgs {
  readonly domain?: string;
}

/** `bunny dns zones dnssec enable`: turn DNSSEC on and print the DS record for the registrar. */
export const dnssecEnableLeaf = toLeaf(
  dns.nativeFlow<EnableArgs>()({
    command: "enable [domain]",
    describe: "Enable DNSSEC for a zone and print its DS record.",
    examples: [["$0 dns zones dnssec enable example.com", "Enable DNSSEC"]],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const data = yield* Progress.step("Enabling DNSSEC...")(
          enableDnssec(zoneId(zone)),
        );
        if (args.output === "json") return data;

        const output = yield* Output;
        yield* output.success(`DNSSEC enabled for ${zone.Domain}.`);
        if (data?.DsRecord) {
          yield* output.log(
            formatKeyValue(
              [
                { key: "DS Record", value: data.DsRecord ?? "" },
                { key: "Digest", value: data.Digest ?? "" },
                { key: "Digest Type", value: data.DigestType ?? "" },
                { key: "Algorithm", value: String(data.Algorithm ?? "") },
                { key: "Key Tag", value: String(data.KeyTag ?? "") },
                { key: "Flags", value: String(data.Flags ?? "") },
                { key: "Public Key", value: data.PublicKey ?? "" },
              ],
              args.output,
            ),
          );
        }
        yield* output.dim(
          "Add the DS record above at your domain registrar to complete DNSSEC setup.",
        );
        return data;
      }),
    json: (data) => data ?? null,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL } },
);

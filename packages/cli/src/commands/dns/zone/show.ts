import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatDateTime, formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { dns } from "../effect.ts";
import { selectZone } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface ShowArgs {
  readonly domain?: string;
}

/** `bunny dns zones show`: one zone's settings. */
export const zoneShowLeaf = toLeaf(
  dns.nativeFlow<ShowArgs>()({
    command: "show [domain]",
    describe: "Show details for a DNS zone.",
    examples: [
      ["$0 dns zones show example.com", "Show zone details"],
      ["$0 dns zones show example.com --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        if (args.output === "json") return zone;

        const nameservers = zone.CustomNameserversEnabled
          ? [zone.Nameserver1, zone.Nameserver2].filter(Boolean).join(", ")
          : "bunny.net (default)";
        const output = yield* Output;
        yield* output.log(
          formatKeyValue(
            [
              { key: "ID", value: String(zone.Id ?? "") },
              { key: "Domain", value: zone.Domain ?? "" },
              { key: "Records", value: String((zone.Records ?? []).length) },
              {
                key: "Nameservers",
                value: zone.NameserversDetected ? "Detected" : "Pending",
              },
              { key: "Nameserver config", value: nameservers },
              { key: "SOA email", value: zone.SoaEmail ?? "-" },
              {
                key: "DNSSEC",
                value: zone.DnsSecEnabled ? "Enabled" : "Disabled",
              },
              {
                key: "Logging",
                value: zone.LoggingEnabled ? "Enabled" : "Disabled",
              },
              { key: "Created", value: formatDateTime(zone.DateCreated) },
              { key: "Modified", value: formatDateTime(zone.DateModified) },
            ],
            args.output,
          ),
        );
        return zone;
      }),
    json: (zone) => zone,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL } },
);

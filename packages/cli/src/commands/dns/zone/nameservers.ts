import { Effect } from "effect";
import { expectedNameservers } from "@/core/dns-nameservers.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { delegationOf, printNameserverSteps } from "../delegation.ts";
import { dns } from "../effect.ts";
import { selectZone } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface NameserversArgs {
  readonly domain?: string;
}

/** `bunny dns zones nameservers`: whether the registrar delegates the zone to bunny.net. */
export const zoneNameserversLeaf = toLeaf(
  dns.nativeFlow<NameserversArgs>()({
    command: "nameservers [domain]",
    aliases: ["ns"],
    describe: "Check whether a zone is delegated to bunny.net.",
    examples: [
      ["$0 dns zones nameservers example.com", "Check the zone's delegation"],
      ["$0 dns zones ns example.com --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const domain = zone.Domain ?? "";
        const custom =
          zone.CustomNameserversEnabled === true &&
          Boolean(zone.Nameserver1 || zone.Nameserver2);
        const nameservers = [...expectedNameservers(zone)];
        // The live registrar delegation; bunny's NameserversDetected flag defaults to true on a fresh zone.
        const { status, resolved } = yield* delegationOf(domain, nameservers);
        const detected = status === "bunny";
        const result = {
          domain,
          custom,
          detected,
          status,
          resolved,
          nameservers,
        };
        if (args.output === "json") return result;

        const output = yield* Output;
        // csv/table/markdown stay machine-readable; only plain text gets the prose guidance.
        if (args.output !== "text") {
          yield* output.log(
            formatKeyValue(
              [
                { key: "Domain", value: domain },
                { key: "Custom", value: custom ? "Yes" : "No" },
                { key: "Detected", value: detected ? "Yes" : "No" },
                { key: "Status", value: status },
                { key: "Resolved", value: resolved.join(" ") },
                { key: "Nameservers", value: nameservers.join(" ") },
              ],
              args.output,
            ),
          );
          return result;
        }
        if (detected) {
          yield* output.success(
            `Nameservers detected and pointing to Bunny DNS for ${domain}.`,
          );
          return result;
        }
        yield* printNameserverSteps(domain, nameservers);
        return result;
      }),
    json: (result) => result,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL } },
);

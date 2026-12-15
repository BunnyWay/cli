import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import {
  type DelegationCheck,
  type DelegationStatus,
  expectedNameservers,
} from "@/core/dns-nameservers.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { type DnsZoneModel, listZones } from "../api.ts";
import { delegationsOf } from "../delegation.ts";
import { dns } from "../effect.ts";

const DELEGATION_LABEL: Record<DelegationStatus, string> = {
  bunny: "Detected",
  other: "Pending",
  unknown: "Unknown",
};

interface Listed {
  readonly zones: ReadonlyArray<DnsZoneModel>;
  readonly checks: ReadonlyArray<DelegationCheck>;
}

/** `bunny dns zones list`: the account's zones with their live delegation. */
export const zoneListLeaf = toLeaf(
  dns.nativeFlow()({
    command: "list",
    aliases: ["ls"],
    describe: "List all DNS zones.",
    examples: [
      ["$0 dns zones list", "List all DNS zones"],
      ["$0 dns zones list --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zones = yield* Progress.step("Fetching DNS zones...")(listZones);
        // bunny's NameserversDetected defaults to true on a fresh zone; resolve the real delegation live.
        const checks =
          zones.length === 0
            ? []
            : yield* Progress.step("Checking nameserver delegation...")(
                delegationsOf(
                  zones.map((zone) => ({
                    domain: zone.Domain ?? "",
                    expected: expectedNameservers(zone),
                  })),
                ),
              );
        const listed: Listed = { zones, checks };
        if (args.output === "json") return listed;

        const output = yield* Output;
        if (zones.length === 0) {
          yield* output.info("No DNS zones found.");
          return listed;
        }
        yield* output.log(
          formatTable(
            ["ID", "Domain", "Records", "DNSSEC", "Nameservers"],
            zones.map((zone, i) => [
              String(zone.Id ?? ""),
              zone.Domain ?? "",
              String((zone.Records ?? []).length),
              zone.DnsSecEnabled ? "Yes" : "No",
              DELEGATION_LABEL[checks[i]?.status ?? "unknown"],
            ]),
            args.output,
          ),
        );
        return listed;
      }),
    json: ({ zones, checks }) =>
      zones.map((zone, i) => {
        const check = checks[i];
        return {
          ...zone,
          // Trust the live result only when conclusive, so a transient resolver failure doesn't flip every zone to pending.
          NameserversDetected:
            check && check.status !== "unknown"
              ? check.status === "bunny"
              : zone.NameserversDetected,
          NameserversDelegation: check?.status ?? "unknown",
          NameserversResolved: check?.resolved ?? [],
        };
      }),
    errors: {},
  }),
);

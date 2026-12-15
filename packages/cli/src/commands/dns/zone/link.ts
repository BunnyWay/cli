import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { DNS_MANIFEST, type DnsManifest } from "../constants.ts";
import { dns } from "../effect.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface LinkArgs {
  readonly domain?: string;
}

/** `bunny dns zones link`: remember a zone for this directory. */
export const zoneLinkLeaf = toLeaf(
  dns.nativeFlow<LinkArgs>()({
    command: "link [domain]",
    describe: `Link this directory to a DNS zone (writes .bunny/${DNS_MANIFEST}).`,
    examples: [
      ["$0 dns zones link example.com", "Link by domain or zone ID"],
      ["$0 dns zones link", "Pick a zone interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          ignoreManifest: true,
        });
        yield* Effect.sync(() =>
          saveManifest<DnsManifest>(DNS_MANIFEST, {
            id: zoneId(zone),
            domain: zone.Domain ?? undefined,
          }),
        );
        if (args.output !== "json") {
          const output = yield* Output;
          yield* output.success(`Linked to ${zone.Domain} (${zone.Id}).`);
        }
        return { id: zone.Id, domain: zone.Domain };
      }),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL } },
);

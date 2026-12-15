import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { exportZone } from "../api.ts";
import { dns } from "../effect.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface ExportArgs {
  readonly domain?: string;
  readonly file?: string;
  readonly save?: boolean;
}

type Exported =
  | { readonly domain: string; readonly file: string }
  | { readonly domain: string; readonly zonefile: string };

/** `bunny dns records export`: the zone as a BIND file, printed or written. */
export const recordExportLeaf = toLeaf(
  dns.nativeFlow<ExportArgs>()({
    command: "export [domain]",
    describe: "Export a zone's records as a BIND zone file.",
    examples: [
      ["$0 dns records export example.com", "Print the zone file to stdout"],
      [
        "$0 dns records export example.com --file ./example.zone",
        "Write to a path",
      ],
      [
        "$0 dns records export example.com --save",
        "Write to ./example.com.zone",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const zonefile = yield* Progress.step("Exporting zone...")(
          exportZone(zoneId(zone)),
        );
        const domain = zone.Domain ?? "";
        const output = yield* Output;
        const outPath = args.file ?? (args.save ? `${domain}.zone` : undefined);
        if (outPath) {
          yield* Effect.promise(() => Bun.write(outPath, zonefile));
          if (args.output !== "json")
            yield* output.success(`Exported ${domain} to ${outPath}.`);
          return { domain, file: outPath } as Exported;
        }
        if (args.output !== "json") yield* output.log(zonefile);
        return { domain, zonefile } as Exported;
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: { domain: DOMAIN_POSITIONAL },
    flags: {
      file: flag.string(
        "file",
        "Write the zone file to this path instead of stdout",
      ),
      save: flag.boolean(
        "save",
        "Write to <domain>.zone in the current directory",
      ),
    },
  },
);

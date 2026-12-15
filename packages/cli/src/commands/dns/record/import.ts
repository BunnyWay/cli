import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DnsZoneModel,
  type ImportResult,
  importZoneText,
} from "../api.ts";
import { dns, refuse } from "../effect.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface ImportArgs {
  readonly domain?: string;
  readonly file?: string;
}

/** Read a BIND zone file (asking for its path when omitted) and import it into a zone. */
export const importZoneFile = (
  args: GlobalArgs,
  zone: DnsZoneModel,
  file?: string,
) =>
  Effect.gen(function* () {
    let path = file;
    if (!path) {
      const prompt = yield* Prompt;
      path = yield* prompt.text({
        message: "Path to the BIND zone file:",
        validate: (typed) =>
          typed.trim() === "" ? "A zone file path is required." : true,
      });
    }
    const target = path;
    const handle = Bun.file(target);
    if (!(yield* Effect.promise(() => handle.exists())))
      return yield* refuse(`File not found: ${target}`);
    const contents = yield* Effect.promise(() => handle.text());
    const result = yield* Progress.step("Importing records...")(
      importZoneText(args, zoneId(zone), contents),
    );
    if (args.output !== "json") {
      const output = yield* Output;
      yield* output.success(
        `Imported into ${zone.Domain}: ${result.RecordsSuccessful ?? 0} added, ${result.RecordsSkipped ?? 0} skipped, ${result.RecordsFailed ?? 0} failed.`,
      );
    }
    return result;
  });

/** `bunny dns records import`: a BIND zone file into a zone. */
export const recordImportLeaf = toLeaf(
  dns.nativeFlow<ImportArgs>()({
    command: "import [domain] [file]",
    describe: "Import DNS records into a zone from a BIND zone file.",
    examples: [
      [
        "$0 dns records import example.com ./zonefile.txt",
        "Import records from a zone file",
      ],
      ["$0 dns records import", "Pick the zone and file interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        return yield* importZoneFile(args, zone, args.file);
      }),
    json: (result: ImportResult) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: DOMAIN_POSITIONAL,
      file: positional.string("file", "Path to the BIND zone file"),
    },
  },
);

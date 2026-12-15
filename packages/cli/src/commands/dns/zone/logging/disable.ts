import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { updateZone } from "../../api.ts";
import { confirmWrite } from "../../confirm.ts";
import { dns } from "../../effect.ts";
import { selectZone, zoneId } from "../../select.ts";
import { DOMAIN_POSITIONAL, FORCE_FLAG } from "../../specs.ts";

interface DisableArgs {
  readonly domain?: string;
  readonly force?: boolean;
}

/** `bunny dns zones logging disable`: stop collecting query logs, after a confirmation. */
export const loggingDisableLeaf = toLeaf(
  dns.nativeFlow<DisableArgs>()({
    command: "disable [domain]",
    describe: "Disable DNS query logging for a zone.",
    examples: [
      [
        "$0 dns zones logging disable example.com",
        "Stop collecting query logs",
      ],
      ["$0 dns zones logging disable example.com --force", "Skip confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const output = yield* Output;
        if (
          !(yield* confirmWrite(
            args,
            `Disable DNS query logging for ${zone.Domain}?`,
          ))
        ) {
          yield* output.log("Cancelled.");
          return zone;
        }
        const data = yield* Progress.step("Disabling logging...")(
          updateZone(zoneId(zone), { LoggingEnabled: false }),
        );
        if (args.output !== "json")
          yield* output.success(
            `DNS query logging disabled for ${zone.Domain}.`,
          );
        return data;
      }),
    json: (data) => data,
    errors: {},
  }),
  { positionals: { domain: DOMAIN_POSITIONAL }, flags: { force: FORCE_FLAG } },
);

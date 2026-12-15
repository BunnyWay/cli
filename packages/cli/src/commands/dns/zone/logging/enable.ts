import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { type UpdateDnsZoneModel, updateZone } from "../../api.ts";
import { dns } from "../../effect.ts";
import { selectZone, zoneId } from "../../select.ts";
import { DOMAIN_POSITIONAL } from "../../specs.ts";

type LoggingUpdate = Pick<
  UpdateDnsZoneModel,
  "LoggingEnabled" | "LoggingIPAnonymizationEnabled" | "LogAnonymizationType"
>;

interface EnableArgs {
  readonly domain?: string;
  readonly anonymizeIp?: boolean;
  readonly anonymization?: string;
}

// LogAnonymizationType: 0 = OneDigit, 1 = Drop
const ANONYMIZATION: Record<string, 0 | 1> = { onedigit: 0, drop: 1 };

/** The update body: a strategy implies anonymization unless it was turned off explicitly. */
export const loggingBody = (args: EnableArgs): LoggingUpdate => {
  const body: LoggingUpdate = { LoggingEnabled: true };
  if (args.anonymizeIp !== undefined)
    body.LoggingIPAnonymizationEnabled = args.anonymizeIp;
  const type =
    args.anonymization === undefined
      ? undefined
      : ANONYMIZATION[args.anonymization];
  if (type !== undefined) {
    body.LogAnonymizationType = type;
    if (args.anonymizeIp === undefined)
      body.LoggingIPAnonymizationEnabled = true;
  }
  return body;
};

/** `bunny dns zones logging enable`: start collecting query logs. */
export const loggingEnableLeaf = toLeaf(
  dns.nativeFlow<EnableArgs>()({
    command: "enable [domain]",
    describe: "Enable DNS query logging for a zone.",
    examples: [
      [
        "$0 dns zones logging enable example.com",
        "Start collecting query logs",
      ],
      [
        "$0 dns zones logging enable example.com --anonymize-ip --anonymization drop",
        "Enable with IP anonymization",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const data = yield* Progress.step("Enabling logging...")(
          updateZone(zoneId(zone), loggingBody(args)),
        );
        if (args.output !== "json") {
          const output = yield* Output;
          yield* output.success(
            `DNS query logging enabled for ${zone.Domain}.`,
          );
          yield* output.dim(
            "Logs start collecting now; allow a few minutes for data.",
          );
        }
        return data;
      }),
    json: (data) => data,
    errors: {},
  }),
  {
    positionals: { domain: DOMAIN_POSITIONAL },
    flags: {
      anonymizeIp: flag.boolean(
        "anonymize-ip",
        "Anonymize client IPs in the logs",
      ),
      anonymization: {
        ...flag.string(
          "anonymization",
          "IP anonymization strategy (default: onedigit)",
        ),
        choices: ["onedigit", "drop"],
      },
    },
  },
);

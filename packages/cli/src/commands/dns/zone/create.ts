import { Progress } from "@bunny.net/effect-kit";
import { Effect, Either } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { expectedNameservers } from "@/core/dns-nameservers.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  addZone,
  type DnsZoneModel,
  findZoneByDomain,
  getZone,
} from "../api.ts";
import { delegationOf, printNameserverSteps } from "../delegation.ts";
import { dns, failureMessage, refuse } from "../effect.ts";
import { addRecordInteractive } from "../record/add.ts";
import { importZoneFile } from "../record/import.ts";
import { discoverImportableRecords } from "../record/scan-records.ts";
import { reviewAndApply, writeRecords } from "../record/write.ts";
import { zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

type StepFailure = Parameters<typeof failureMessage>[0];

interface CreateArgs {
  readonly domain?: string;
  readonly import?: boolean;
}

/** Scan the domain's current provider and import what it serves; a failed scan is a warning, not a failure. */
const scanAndImport = (
  args: GlobalArgs,
  zone: DnsZoneModel,
  domain: string,
  assumeYes: boolean,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const scanned = yield* Progress.step(
      "Scanning for existing DNS records...",
    )(
      Effect.either(
        Effect.gen(function* () {
          // Re-fetch so records added earlier in the menu aren't offered again.
          const fresh = yield* Effect.orElseSucceed(
            getZone(zoneId(zone)),
            () => zone,
          );
          const records = yield* discoverImportableRecords(args, fresh);
          return { fresh, records };
        }),
      ),
    );
    yield* output.log("");
    if (Either.isLeft(scanned)) {
      yield* output.warn(
        `Couldn't scan for existing records: ${failureMessage(scanned.left)}`,
      );
      return;
    }
    const { fresh, records } = scanned.right;
    if (records.length === 0) {
      yield* output.info(`No existing records found for ${domain}.`);
      return;
    }
    yield* reviewAndApply({
      zone: fresh,
      records,
      // Always an interactive text flow here: table/csv/markdown still get the review.
      output: "text",
      selectMessage: `Found ${records.length} existing record(s) for ${domain} at your current provider. Select which to import:`,
      spinnerLabel: "Importing records...",
      successFor: (n) => `Imported ${n} record(s) into ${domain}.`,
      assumeYes,
    });
  });

/** After creating the zone, populate it (scan, upload, manual) until the person moves on to nameservers. */
const offerNextSteps = (args: GlobalArgs, zone: DnsZoneModel, domain: string) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const output = yield* Output;
    for (;;) {
      const next = yield* Effect.orElseSucceed(
        prompt.select({
          message: "What next?",
          choices: [
            {
              title: "Scan for existing records at your current provider",
              value: "scan",
            },
            { title: "Upload a zone file (BIND)", value: "import" },
            { title: "Add records manually", value: "manual" },
            { title: "Continue to nameserver setup", value: "continue" },
          ],
        }),
        () => "continue",
      );
      if (next === "continue") return;
      // A cancelled or refused sub-step keeps the menu alive.
      const keepGoing = <A, E extends StepFailure, R>(
        step: Effect.Effect<A, E, R>,
      ) =>
        Effect.catchAll(Effect.asVoid(step), (failure: StepFailure) =>
          output.warn(
            failure._tag === "PromptUnanswered"
              ? "Cancelled."
              : failureMessage(failure),
          ),
        );
      if (next === "scan")
        yield* keepGoing(scanAndImport(args, zone, domain, false));
      else if (next === "import")
        yield* keepGoing(importZoneFile({ ...args, output: "text" }, zone));
      else
        yield* keepGoing(
          addRecordInteractive({ args: { ...args, output: "text" }, zone }),
        );
      yield* output.log("");
    }
  });

interface Created {
  readonly zone: DnsZoneModel | undefined;
  readonly domain: string;
  readonly importedRecords?: number;
  readonly failedRecords?: number;
  readonly importError?: string;
}

/** `bunny dns zones create`: a new zone, then records and the nameserver steps. */
export const zoneCreateLeaf = toLeaf(
  dns.nativeFlow<CreateArgs>()({
    command: "create [domain]",
    aliases: ["add"],
    describe: "Create a new DNS zone.",
    examples: [
      ["$0 dns zones create example.com", "Create a zone for example.com"],
      ["$0 dns zones create", "Interactive: prompts for the domain"],
      [
        "$0 dns zones create example.com --import",
        "Create the zone and import existing records without prompting",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const output = yield* Output;

        let domain = args.domain?.trim();
        if (!domain && interactive) {
          const prompt = yield* Prompt;
          domain = (yield* prompt.text({
            message: "Domain to manage DNS for:",
            validate: (typed) =>
              typed.trim() === "" ? "A domain is required." : true,
          })).trim();
        }
        if (!domain) {
          return yield* refuse(
            "A domain is required.",
            "Pass the domain: bunny dns zones create example.com",
          );
        }
        const name = domain;

        const created = yield* Progress.step("Creating DNS zone...")(
          Effect.gen(function* () {
            yield* addZone(name);
            // Look the new zone up to report its ID; a failed lookup must not mask the created zone.
            return yield* Effect.orElseSucceed(
              findZoneByDomain(name),
              () => undefined,
            );
          }),
        );

        if (args.output === "json") {
          if (args.import !== true || created?.Id == null)
            return { zone: created, domain: name } satisfies Created;
          const imported = yield* Effect.either(
            Effect.gen(function* () {
              const records = yield* discoverImportableRecords(args, created);
              return records.length
                ? yield* writeRecords(created, records)
                : { applied: [], failures: [] };
            }),
          );
          if (Either.isLeft(imported)) {
            return {
              zone: created,
              domain: name,
              importError: failureMessage(imported.left),
            } satisfies Created;
          }
          return {
            zone: created,
            domain: name,
            importedRecords: imported.right.applied.length,
            failedRecords: imported.right.failures.length,
          } satisfies Created;
        }

        yield* output.success(
          created?.Id
            ? `Created DNS zone ${name} (ID: ${created.Id}).`
            : `Created DNS zone ${name}.`,
        );

        // --import is an explicit migration action: scan and import everything without asking.
        if (created?.Id != null && args.import === true)
          yield* scanAndImport(args, created, name, true);

        // The records menu only runs with a terminal, so `zones create <domain>` stays scriptable.
        if (created?.Id != null && args.import === undefined && interactive)
          yield* offerNextSteps(args, created, name);

        // Already pointed at bunny before the zone existed: no setup steps.
        const nameservers = expectedNameservers(created ?? {});
        const { status } = yield* Progress.step(
          "Checking nameserver delegation...",
        )(delegationOf(name, nameservers));
        yield* output.log("");
        if (status === "bunny") {
          yield* output.success(
            "Nameservers already point to bunny.net: no changes needed.",
          );
        } else {
          yield* printNameserverSteps(name, nameservers);
        }
        return { zone: created, domain: name } satisfies Created;
      }),
    json: (result: Created) => ({
      ...(result.zone ?? { Domain: result.domain }),
      ...(result.importedRecords != null
        ? { ImportedRecords: result.importedRecords }
        : {}),
      ...(result.failedRecords ? { FailedRecords: result.failedRecords } : {}),
      ...(result.importError ? { ImportError: result.importError } : {}),
    }),
    // --import is an explicit migration action: fail loudly when it couldn't run or wrote nothing.
    exitCode: (result: Created) =>
      result.importError ||
      (result.importedRecords === 0 && result.failedRecords)
        ? 1
        : 0,
    errors: {},
  }),
  {
    positionals: {
      domain: { ...DOMAIN_POSITIONAL, describe: "Domain to manage DNS for" },
    },
    flags: {
      import: flag.boolean(
        "import",
        "Scan and import all existing records without prompting (--no-import skips the records menu)",
      ),
    },
  },
);

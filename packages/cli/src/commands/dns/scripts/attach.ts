import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type AddDnsRecordModel,
  addRecord,
  type DnsRecordModel,
} from "../api.ts";
import { confirmWrite } from "../confirm.ts";
import { dns } from "../effect.ts";
import {
  formatRecordValue,
  RECORD_TYPES,
  recordName,
  recordTypeLabel,
} from "../record-types.ts";
import { selectZone, zoneId } from "../select.ts";
import { FORCE_FLAG } from "../specs.ts";
import { fetchDnsScript } from "./api.ts";
import { resolveDnsScriptId } from "./interactive.ts";

interface AttachArgs {
  readonly domain?: string;
  readonly name?: string;
  readonly script?: number;
  readonly ttl?: number;
  readonly force?: boolean;
}

/** An existing record, for the conflict warning. */
const describeRecord = (record: DnsRecordModel): string => {
  const value = formatRecordValue(record);
  return value
    ? `${recordTypeLabel(record.Type)} → ${value}`
    : recordTypeLabel(record.Type);
};

/** `bunny dns scripts attach`: route a name at a DNS script with a SCRIPT record, after a confirmation. */
export const scriptsAttachLeaf = toLeaf(
  dns.nativeFlow<AttachArgs>()({
    command: "attach [domain] [name]",
    describe: "Attach a Scriptable DNS script to a domain.",
    examples: [
      ["$0 dns scripts attach", "Pick a zone and the linked script"],
      [
        "$0 dns scripts attach example.com api --script 12345",
        "Route api.example.com at script 12345",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const output = yield* Output;

        const scriptId = yield* resolveDnsScriptId(
          args.script,
          "attach",
          interactive,
        );
        const script = yield* fetchDnsScript(scriptId);
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });

        let nameInput = args.name;
        if (nameInput === undefined && interactive) {
          const prompt = yield* Prompt;
          nameInput = yield* prompt.text({
            message: "Record name ('@' for apex):",
            initial: "@",
          });
        }
        const name = (nameInput || "@").trim();
        const targetName = name === "@" ? "" : name;
        const isApex = targetName === "";
        const hostLabel = isApex ? zone.Domain : `${targetName}.${zone.Domain}`;
        const scriptLabel = script.Name ?? scriptId;

        const record: AddDnsRecordModel = {
          Type: RECORD_TYPES.SCRIPT,
          Name: targetName,
          ScriptId: scriptId,
        };
        if (args.ttl !== undefined) record.Ttl = args.ttl;

        // Records already at this name, so a clobber is never silent.
        const atName = (zone.Records ?? []).filter(
          (existing) => (existing.Name ?? "") === targetName,
        );
        const warning = isApex
          ? `This repoints the root domain ${zone.Domain} to script ${scriptLabel}.`
          : `Attach script ${scriptLabel} to ${hostLabel}.`;
        const conflict = atName.length
          ? ` ${hostLabel} already has ${atName.map(describeRecord).join(", ")}; the SCRIPT record is added alongside ${atName.length > 1 ? "them" : "it"}.`
          : "";
        const confirmed = yield* confirmWrite(
          args,
          `${warning}${conflict} Continue?`,
          {
            message: "Refusing to attach a DNS script without confirmation.",
            hint: "Re-run with --force to attach non-interactively.",
          },
        );
        if (!confirmed) {
          yield* output.info("Cancelled.");
          return undefined;
        }

        const data = yield* Progress.step("Attaching...")(
          addRecord(zoneId(zone), record),
        );
        if (args.output !== "json")
          yield* output.success(
            `Attached DNS script ${scriptLabel} to ${hostLabel}${data?.Id != null ? ` (record ${data.Id})` : ""}.`,
          );
        return {
          zoneId: zone.Id,
          recordId: data?.Id ?? null,
          scriptId,
          name: recordName(targetName),
        };
      }),
    json: (result) => result ?? null,
    errors: {},
  }),
  {
    positionals: {
      domain: positional.string(
        "domain",
        "Domain or zone ID (prompted when omitted)",
      ),
      name: positional.string(
        "name",
        "Record name (use '@' for the zone apex)",
      ),
    },
    flags: {
      script: flag.number(
        "script",
        "DNS script ID (uses the linked script if omitted)",
      ),
      ttl: flag.number("ttl", "Time to live in seconds"),
      force: {
        ...FORCE_FLAG,
        names: ["force"],
        describe: "Skip the confirmation prompt",
      },
    },
  },
);

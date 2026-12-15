import { Progress } from "@bunny.net/effect-kit";
import { Effect, Either } from "effect";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type AddDnsRecordModel,
  addRecord,
  type DnsRecordModel,
  type DnsZoneModel,
} from "../api.ts";
import { askNumber, askText } from "../ask.ts";
import { attempt, dns, refuse } from "../effect.ts";
import {
  CAA_TAGS,
  type DnsRecordTypes,
  parseRecordType,
  RECORD_TYPE_META,
  RECORD_TYPES,
  recordName,
  recordTypeLabel,
} from "../record-types.ts";
import type { AnswerKind } from "../scripts/constants.ts";
import { pickOrCreateDnsScript } from "../scripts/interactive.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";
import { buildRecord } from "./build.ts";
import { pickAndApplyPreset } from "./preset.ts";
import { allFailed, type WriteRecordsResult, writeDocument } from "./write.ts";

interface AddArgs {
  readonly domain?: string;
  readonly name?: string;
  readonly type?: string;
  readonly values?: ReadonlyArray<string>;
  readonly ttl?: number;
  readonly comment?: string;
  readonly pullZone?: number;
  readonly script?: number;
}

const apex = (name: string) => (name === "@" ? "" : name);

/** Ask for a record's fields when its values were not given. */
const promptRecord = (type: DnsRecordTypes, name: string) =>
  Effect.gen(function* () {
    const record: AddDnsRecordModel = { Type: type, Name: apex(name) };
    if (type === RECORD_TYPES.PULLZONE) {
      record.PullZoneId = yield* askNumber({ message: "Pull zone ID:" });
      return record;
    }
    if (type === RECORD_TYPES.SCRIPT) {
      record.ScriptId = yield* askNumber({ message: "Script ID:" });
      return record;
    }
    if (type === RECORD_TYPES.MX) {
      record.Value = yield* askText("Mail server:");
      record.Priority =
        (yield* askNumber({ message: "Priority:", initial: 10 })) ?? 10;
      return record;
    }
    if (type === RECORD_TYPES.SRV) {
      record.Priority =
        (yield* askNumber({ message: "Priority:", initial: 10 })) ?? 10;
      record.Weight =
        (yield* askNumber({ message: "Weight:", initial: 0 })) ?? 0;
      record.Port = yield* askNumber({ message: "Port:" });
      record.Value = yield* askText("Target:");
      return record;
    }
    if (type === RECORD_TYPES.CAA) {
      record.Flags = (yield* askNumber({ message: "Flags:", initial: 0 })) ?? 0;
      const prompt = yield* Prompt;
      record.Tag = yield* prompt.select({
        message: "Tag:",
        choices: CAA_TAGS.map((tag) => ({ title: tag, value: tag })),
      });
      record.Value = yield* askText("Value:");
      return record;
    }
    record.Value = yield* askText("Value:");
    return record;
  });

/** Write one record and report it; the API's record is the JSON document. */
const writeAndReport = (
  args: GlobalArgs,
  zone: DnsZoneModel,
  record: AddDnsRecordModel,
) =>
  Effect.gen(function* () {
    const data = yield* Progress.step("Adding record...")(
      addRecord(zoneId(zone), record),
    );
    if (args.output !== "json") {
      const output = yield* Output;
      yield* output.success(
        `Added ${recordTypeLabel(record.Type as number)} record ${recordName(record.Name)} to ${zone.Domain}${data?.Id != null ? ` (ID: ${data.Id})` : ""}.`,
      );
    }
    return data;
  });

// The types a DNS script can answer for, offered a script-computed value.
const SCRIPTABLE_ANSWERS = new Set<number>([
  RECORD_TYPES.A,
  RECORD_TYPES.AAAA,
  RECORD_TYPES.CNAME,
  RECORD_TYPES.TXT,
]);

/**
 * Build one record by asking (type, name, fields, the Scriptable DNS option
 * for A/AAAA/CNAME/TXT, TTL) and write it. Used by `records add` and by
 * the menu after `zones create`.
 */
export const addRecordInteractive = (opts: {
  readonly args: GlobalArgs;
  readonly zone: DnsZoneModel;
  readonly name?: string;
  readonly ttl?: number;
  readonly comment?: string;
}) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const type = yield* prompt.select<DnsRecordTypes>({
      message: "Record type:",
      choices: RECORD_TYPE_META.map((meta) => ({
        title:
          meta.group === "Bunny" ? `${meta.name}  ${meta.group}` : meta.name,
        value: meta.value,
      })),
    });
    const name =
      opts.name ??
      (yield* prompt.text({
        message: "Record name ('@' for apex):",
        initial: "@",
      })) ??
      "@";

    let useScript = type === RECORD_TYPES.SCRIPT;
    let starterKind: AnswerKind | undefined;
    if (!useScript && SCRIPTABLE_ANSWERS.has(type)) {
      const source = yield* prompt.select({
        message: "Value source:",
        choices: [
          { title: "Static value", value: "static" },
          { title: "Computed by a script (Scriptable DNS)", value: "script" },
        ],
      });
      if (source === "script") {
        useScript = true;
        starterKind = recordTypeLabel(type) as AnswerKind;
      }
    }

    let record: AddDnsRecordModel;
    if (useScript) {
      const picked = yield* pickOrCreateDnsScript({
        ...(starterKind ? { starterKind } : {}),
        defaultName: `${opts.zone.Domain ?? "dns"}-script`,
      });
      record = {
        Type: RECORD_TYPES.SCRIPT,
        Name: apex(name || "@"),
        ScriptId: picked.id,
      };
    } else {
      record = yield* promptRecord(type, name || "@");
    }

    if (opts.ttl === undefined) {
      const ttl = yield* askNumber({
        message: "TTL (seconds, blank for default):",
        optional: true,
      });
      if (ttl !== undefined) record.Ttl = ttl;
    } else {
      record.Ttl = opts.ttl;
    }
    if (opts.comment !== undefined) record.Comment = opts.comment;

    return yield* writeAndReport(opts.args, opts.zone, record);
  });

type Added =
  | { readonly kind: "record"; readonly data: DnsRecordModel | undefined }
  | { readonly kind: "preset"; readonly result: WriteRecordsResult };

/** `bunny dns records add`: one record from arguments, or the wizard when the type is left out. */
export const recordAddLeaf = toLeaf(
  dns.nativeFlow<AddArgs>()({
    command: "add [domain] [name] [type] [values..]",
    describe: "Add a DNS record to a zone (interactive when args are omitted).",
    examples: [
      ["$0 dns records add example.com api A 198.51.100.1", "Add an A record"],
      [
        "$0 dns records add example.com '@' MX mail.example.com 10",
        "Add an MX record",
      ],
      [
        "$0 dns records add example.com '@' SRV 10 0 389 sip.example.com",
        "Add an SRV record",
      ],
      [
        "$0 dns records add example.com '@' CAA '0 issue \"letsencrypt.org\"'",
        "Add a CAA record",
      ],
      [
        '$0 dns records add example.com api A 198.51.100.1 --ttl 300 --comment "API origin"',
        "Set the TTL and a comment",
      ],
      [
        "$0 dns records add example.com cdn PullZone --pull-zone 12345",
        "Point a name at a pull zone",
      ],
      [
        "$0 dns records add example.com fn Script --script 67890",
        "Answer a name from an Edge Script",
      ],
      ["$0 dns records add", "Interactive wizard"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const canAsk = yield* interactivity.canPrompt(args.output);
        // The wizard runs when the record type wasn't given positionally.
        const wizard = !args.type;
        if (wizard && !canAsk) {
          return yield* refuse(
            "A record type is required.",
            "Pass positional args: bunny dns records add example.com api A 198.51.100.1",
          );
        }

        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });

        if (wizard) {
          const prompt = yield* Prompt;
          const mode = yield* prompt.select({
            message: "What would you like to add?",
            choices: [
              { title: "A single record", value: "manual" },
              {
                title: "A preset (email providers, verification, security)",
                value: "preset",
              },
            ],
          });
          if (mode === "preset") {
            const result = yield* pickAndApplyPreset({
              zone,
              output: args.output,
            });
            return { kind: "preset", result } as Added;
          }
          const data = yield* addRecordInteractive({
            args,
            zone,
            ...(args.name === undefined ? {} : { name: args.name }),
            ...(args.ttl === undefined ? {} : { ttl: args.ttl }),
            ...(args.comment === undefined ? {} : { comment: args.comment }),
          });
          return { kind: "record", data } as Added;
        }

        const typed = args.type ?? "";
        const type = yield* attempt(() => parseRecordType(typed));
        const name = args.name ?? "@";
        const values = (args.values ?? []).map(String);
        const built = yield* Effect.either(
          attempt(() =>
            buildRecord(type, name, values, {
              PullZoneId: args.pullZone,
              ScriptId: args.script,
            }),
          ),
        );
        // A missing value is asked for, but only when none were given and someone can answer.
        const record = Either.isRight(built)
          ? built.right
          : values.length > 0 || !canAsk
            ? yield* Effect.fail(built.left)
            : yield* promptRecord(type, name);
        if (args.ttl !== undefined) record.Ttl = args.ttl;
        if (args.comment !== undefined) record.Comment = args.comment;

        const data = yield* writeAndReport(args, zone, record);
        return { kind: "record", data } as Added;
      }),
    json: (added: Added) =>
      added.kind === "record"
        ? (added.data ?? null)
        : writeDocument(added.result),
    exitCode: (added: Added) =>
      added.kind === "preset" && allFailed(added.result) ? 1 : 0,
    errors: {},
  }),
  {
    positionals: {
      domain: DOMAIN_POSITIONAL,
      name: positional.string(
        "name",
        "Record name (use '@' for the zone apex)",
      ),
      type: positional.string(
        "type",
        "Record type (A, AAAA, CNAME, TXT, MX, SRV, CAA, NS, ...)",
      ),
      values: list.positional(
        "values",
        "Record value(s); see examples for per-type ordering",
      ),
    },
    flags: {
      ttl: flag.number("ttl", "Time to live in seconds"),
      comment: flag.string("comment", "Optional comment for the record"),
      pullZone: flag.number("pull-zone", "Pull zone ID (for PullZone records)"),
      script: flag.number("script", "Edge Script ID (for Script records)"),
    },
  },
);

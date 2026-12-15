import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DnsRecordModel,
  type UpdateDnsRecordModel,
  updateRecord,
} from "../api.ts";
import { askNumber } from "../ask.ts";
import { attempt, dns, refuse } from "../effect.ts";
import {
  CAA_TAGS,
  parseRecordType,
  RECORD_TYPES,
  recordName,
} from "../record-types.ts";
import { selectRecord, selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface UpdateArgs {
  readonly domain?: string;
  readonly id?: number;
  readonly name?: string;
  readonly value?: string;
  readonly type?: string;
  readonly ttl?: number;
  readonly priority?: number;
  readonly weight?: number;
  readonly port?: number;
  readonly flags?: number;
  readonly tag?: string;
  readonly comment?: string;
  readonly disabled?: boolean;
  readonly pullZone?: number;
  readonly script?: number;
}

const FIELD_FLAGS = [
  "name",
  "value",
  "type",
  "ttl",
  "priority",
  "weight",
  "port",
  "flags",
  "tag",
  "comment",
  "disabled",
  "pullZone",
  "script",
] as const;

const FIELD_PROMPTS = {
  Value: { message: "Value:", kind: "text" },
  Name: { message: "Record name ('@' for apex):", kind: "text" },
  Ttl: { message: "TTL (seconds):", kind: "number" },
  Priority: { message: "Priority:", kind: "number" },
  Weight: { message: "Weight:", kind: "number" },
  Port: { message: "Port:", kind: "number" },
  Flags: { message: "Flags:", kind: "number" },
  Tag: { message: "Tag:", kind: "tag" },
  Comment: { message: "Comment:", kind: "text" },
  PullZoneId: { message: "Pull zone ID:", kind: "number" },
  ScriptId: { message: "Edge Script ID:", kind: "number" },
} as const;
type PromptableField = keyof typeof FIELD_PROMPTS;
type NumberField =
  | "Ttl"
  | "Priority"
  | "Weight"
  | "Port"
  | "Flags"
  | "PullZoneId"
  | "ScriptId";
type TextField = "Value" | "Name" | "Comment";

/** Ask which fields to change, then each new value. */
const promptFieldChanges = (existing: DnsRecordModel) =>
  Effect.gen(function* () {
    const fields: { title: string; value: PromptableField | "Disabled" }[] = [];
    // PullZone/Script records have no Value; their target is the linked resource ID.
    if (existing.Type === RECORD_TYPES.PULLZONE) {
      fields.push({
        title: `Pull zone (${existing.LinkName || "unknown"})`,
        value: "PullZoneId",
      });
    } else if (existing.Type === RECORD_TYPES.SCRIPT) {
      fields.push({
        title: `Script (${existing.LinkName || "unknown"})`,
        value: "ScriptId",
      });
    } else {
      fields.push({ title: `Value (${existing.Value ?? ""})`, value: "Value" });
    }
    fields.push({
      title: `Name (${recordName(existing.Name)})`,
      value: "Name",
    });
    fields.push({ title: `TTL (${existing.Ttl ?? "default"})`, value: "Ttl" });
    if (existing.Type === RECORD_TYPES.MX || existing.Type === RECORD_TYPES.SRV)
      fields.push({
        title: `Priority (${existing.Priority ?? 0})`,
        value: "Priority",
      });
    if (existing.Type === RECORD_TYPES.SRV) {
      fields.push({
        title: `Weight (${existing.Weight ?? 0})`,
        value: "Weight",
      });
      fields.push({ title: `Port (${existing.Port ?? 0})`, value: "Port" });
    }
    if (existing.Type === RECORD_TYPES.CAA) {
      fields.push({ title: `Flags (${existing.Flags ?? 0})`, value: "Flags" });
      fields.push({ title: `Tag (${existing.Tag ?? ""})`, value: "Tag" });
    }
    fields.push({
      title: `Comment (${existing.Comment || "none"})`,
      value: "Comment",
    });
    fields.push({
      title: existing.Disabled ? "Enable the record" : "Disable the record",
      value: "Disabled",
    });

    const prompt = yield* Prompt;
    const picked = yield* prompt.multiselect({
      message: "Fields to change:",
      choices: fields,
      hint: "Space to toggle, Enter to confirm",
      instructions: false,
    });
    if (picked.length === 0) return yield* refuse("No changes requested.");

    const changes: Partial<UpdateDnsRecordModel> = {};
    for (const field of picked) {
      if (field === "Disabled") {
        changes.Disabled = !existing.Disabled;
        continue;
      }
      const spec = FIELD_PROMPTS[field];
      if (spec.kind === "tag") {
        changes.Tag = yield* prompt.select({
          message: spec.message,
          choices: CAA_TAGS.map((tag) => ({ title: tag, value: tag })),
          initial: Math.max(0, CAA_TAGS.indexOf(existing.Tag ?? "")),
        });
      } else if (spec.kind === "number") {
        // The linked PullZoneId/ScriptId aren't on the record model, so they start blank.
        const numeric = field as NumberField;
        const initial =
          numeric === "PullZoneId" || numeric === "ScriptId"
            ? undefined
            : existing[numeric];
        const value = yield* askNumber({
          message: spec.message,
          ...(initial == null ? {} : { initial }),
        });
        if (value !== undefined) changes[numeric] = value;
      } else {
        const textual = field as TextField;
        const initial =
          textual === "Name" ? recordName(existing.Name) : existing[textual];
        const value = yield* prompt.text({
          message: spec.message,
          ...(initial == null ? {} : { initial }),
        });
        changes[textual] = textual === "Name" && value === "@" ? "" : value;
      }
    }
    return changes;
  });

/** The body seeded from the record, so the fields left alone (advanced settings included) are kept. */
const seededBody = (existing: DnsRecordModel): UpdateDnsRecordModel => {
  const body: UpdateDnsRecordModel = {
    Type: existing.Type ?? null,
    Ttl: existing.Ttl ?? null,
    Value: existing.Value ?? null,
    Name: existing.Name ?? null,
    Weight: existing.Weight ?? null,
    Priority: existing.Priority ?? null,
    Flags: existing.Flags ?? null,
    Tag: existing.Tag ?? null,
    Port: existing.Port ?? null,
    Disabled: existing.Disabled ?? null,
    Comment: existing.Comment ?? null,
    Accelerated: existing.Accelerated ?? null,
    MonitorType: existing.MonitorType ?? null,
    GeolocationLatitude: existing.GeolocationLatitude ?? null,
    GeolocationLongitude: existing.GeolocationLongitude ?? null,
    LatencyZone: existing.LatencyZone ?? null,
    SmartRoutingType: existing.SmartRoutingType ?? null,
    EnviromentalVariables: existing.EnviromentalVariables ?? null,
    AutoSslIssuance: existing.AutoSslIssuance ?? null,
  };
  // AcceleratedPullZoneId is the CDN-acceleration pull zone, not a PullZone record's link: seeded only when accelerated.
  if (existing.Accelerated && existing.AcceleratedPullZoneId != null)
    body.PullZoneId = existing.AcceleratedPullZoneId;
  return body;
};

/** `bunny dns records update`: change a record's fields, by flag or by prompt. */
export const recordUpdateLeaf = toLeaf(
  dns.nativeFlow<UpdateArgs>()({
    command: "update [domain] [id]",
    aliases: ["edit"],
    describe: "Update an existing DNS record (prompts when args are omitted).",
    examples: [
      [
        "$0 dns records update example.com 123 --value 198.51.100.2",
        "Change a record value",
      ],
      ["$0 dns records update example.com 123 --ttl 3600", "Change the TTL"],
      ["$0 dns records update example.com 123 --disabled", "Disable a record"],
      [
        "$0 dns records update example.com 123 --name www --type CNAME --value example.com",
        "Rename a record and change its type",
      ],
      [
        "$0 dns records update example.com 123 --priority 20",
        "Change an MX record's priority",
      ],
      [
        "$0 dns records update example.com 123 --pull-zone 12345",
        "Point a PullZone record at another pull zone",
      ],
      [
        "$0 dns records update example.com --value 198.51.100.2",
        "Pick the record interactively",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const existing = yield* selectRecord(
          zone,
          args.id,
          "update",
          args.output,
        );
        const recordId = existing.Id as number;

        const hasFieldFlags = FIELD_FLAGS.some((f) => args[f] !== undefined);
        const interactivity = yield* Interactivity;
        if (!hasFieldFlags && !(yield* interactivity.canPrompt(args.output))) {
          return yield* refuse(
            "No changes requested.",
            "Pass at least one field flag, e.g. --value 198.51.100.2 or --ttl 3600.",
          );
        }

        const body = seededBody(existing);
        if (!hasFieldFlags)
          Object.assign(body, yield* promptFieldChanges(existing));
        if (args.name !== undefined)
          body.Name = args.name === "@" ? "" : args.name;
        if (args.value !== undefined) body.Value = args.value;
        if (args.type !== undefined) {
          const type = args.type;
          body.Type = yield* attempt(() => parseRecordType(type));
        }
        if (args.ttl !== undefined) body.Ttl = args.ttl;
        if (args.priority !== undefined) body.Priority = args.priority;
        if (args.weight !== undefined) body.Weight = args.weight;
        if (args.port !== undefined) body.Port = args.port;
        if (args.flags !== undefined) body.Flags = args.flags;
        if (args.tag !== undefined) body.Tag = args.tag;
        if (args.comment !== undefined) body.Comment = args.comment;
        if (args.disabled !== undefined) body.Disabled = args.disabled;
        if (args.pullZone !== undefined) body.PullZoneId = args.pullZone;
        if (args.script !== undefined) body.ScriptId = args.script;

        const output = yield* Output;
        yield* Progress.step("Updating record...")(
          updateRecord(zoneId(zone), recordId, body),
        );
        if (args.output !== "json")
          yield* output.success(
            `Updated record ${recordName(body.Name)} (ID: ${recordId}) in ${zone.Domain}.`,
          );
        return { zoneId: zone.Id, id: recordId, ...body };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: DOMAIN_POSITIONAL,
      id: positional.number("id", "Record ID"),
    },
    flags: {
      name: flag.string("name", "Record name ('@' for apex)"),
      value: flag.string("value", "Record value"),
      type: flag.string("type", "Record type"),
      ttl: flag.number("ttl", "Time to live in seconds"),
      priority: flag.number("priority", "Priority (MX/SRV)"),
      weight: flag.number("weight", "Weight (SRV)"),
      port: flag.number("port", "Port (SRV)"),
      flags: flag.number("flags", "Flags (CAA)"),
      tag: flag.string("tag", "Tag (CAA)"),
      comment: flag.string("comment", "Comment for the record"),
      disabled: flag.boolean("disabled", "Disable the record"),
      pullZone: flag.number("pull-zone", "Pull zone ID (for PullZone records)"),
      script: flag.number("script", "Edge Script ID (for Script records)"),
    },
  },
);

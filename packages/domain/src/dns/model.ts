/**
 * A DNS zone as a person setting one up means it: the nameservers to give
 * the registrar, and the records a mail provider or a verification asks for.
 *
 * | Business object | Resources                                                     |
 * | --------------- | ------------------------------------------------------------- |
 * | ZoneNameservers | DNS zone (`dns.zones.get`): its nameservers and detection     |
 * | PresetApplied   | DNS zone's records (`dns.zones.get`, `dns.records.add`)       |
 * | DnsPresets      | The presets the overlay declares (`args`, from the IR)        |
 *
 * Presets are data (generator/overlay/content/dns/presets.jsonc); what's here fills one
 * in and says which of its records a zone has already.
 */
import { Schema } from "effect";
import { DnsZoneId } from "../kernel/ids.ts";

// The presets, as the overlay declares them (the action's `args`) ---------------------

export const PresetParam = Schema.Struct({
  key: Schema.NonEmptyString,
  description: Schema.String,
  default: Schema.optionalKey(Schema.String),
  required: Schema.optionalKey(Schema.Boolean),
});
export type PresetParam = typeof PresetParam.Type;

/** The record types a preset adds, by the names `dns records add --type` takes. */
export const PresetRecordType = Schema.Literals(["A", "AAAA", "CNAME", "TXT", "MX", "CAA"]);
export type PresetRecordType = typeof PresetRecordType.Type;

export const PresetRecord = Schema.Struct({
  type: PresetRecordType,
  name: Schema.String,
  value: Schema.String,
  priority: Schema.optionalKey(Schema.Int),
  flags: Schema.optionalKey(Schema.Int),
  tag: Schema.optionalKey(Schema.String),
  when: Schema.optionalKey(Schema.String),
  unless: Schema.optionalKey(Schema.String),
});
export type PresetRecord = typeof PresetRecord.Type;

export const Preset = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.String,
  category: Schema.String,
  description: Schema.String,
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  params: Schema.Array(PresetParam),
  records: Schema.Array(PresetRecord),
});
export type Preset = typeof Preset.Type;

/** What `dns records preset` and `presets` are given as `args`. */
export const PresetArgs = Schema.Struct({ presets: Schema.Array(Preset) });

// Documents ---------------------------------------------------------------------------

/** A record as a preset adds it: `name` is `@` at the zone's apex. */
export const DnsRecord = Schema.Struct({
  type: Schema.String,
  name: Schema.String,
  value: Schema.String,
  priority: Schema.optionalKey(Schema.Int),
  flags: Schema.optionalKey(Schema.Int),
  tag: Schema.optionalKey(Schema.String),
});
export type DnsRecord = typeof DnsRecord.Type;

/** What `dns records preset` did: records added, and the ones the zone had already. */
export const PresetApplied = Schema.Struct({
  zone: DnsZoneId,
  domain: Schema.String,
  preset: Schema.String,
  added: Schema.Array(DnsRecord),
  /** Already in the zone, with the same type, name and value: nothing sent. */
  skipped: Schema.Array(DnsRecord),
});
export type PresetApplied = typeof PresetApplied.Type;

/** `dns records presets`: each preset and the values it takes. */
export const DnsPresets = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    category: Schema.String,
    description: Schema.String,
    aliases: Schema.Array(Schema.String),
    /** `--param` keys: `did (required)`, `region (default com)`. */
    params: Schema.Array(Schema.String),
  }),
);
export type DnsPresets = typeof DnsPresets.Type;

/** `dns zones export`: the zone file, printed, or in `files` for the interface to write. */
export const ZoneFile = Schema.Struct({
  zone: DnsZoneId,
  domain: Schema.String,
  /** The BIND zone file, when it isn't written to a file. */
  zonefile: Schema.optionalKey(Schema.String),
  /** With --out: the file to write. The interface writes it and prints the rest. */
  files: Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number, bytes: Schema.Uint8Array })),
});
export type ZoneFile = typeof ZoneFile.Type;

/** `dns zones nameservers`: what to set at the registrar. */
export const ZoneNameservers = Schema.Struct({
  zone: DnsZoneId,
  domain: Schema.String,
  /** The nameservers the registrar should list: bunny.net's, or the zone's custom ones. */
  nameservers: Schema.Array(Schema.String),
  custom: Schema.Boolean,
  /** bunny.net has seen the domain delegated to them, by its last check. */
  detected: Schema.Boolean,
  /** When bunny.net checks again. */
  nextCheck: Schema.optionalKey(Schema.String),
});
export type ZoneNameservers = typeof ZoneNameservers.Type;

// Behaviour: pure functions over the presets --------------------------------------------

/** A preset by its id or an alias, in any case. */
export const findPreset = (presets: ReadonlyArray<Preset>, name: string) => {
  const wanted = name.trim().toLowerCase();
  return presets.find(
    (preset) => preset.id === wanted || (preset.aliases ?? []).some((alias) => alias.toLowerCase() === wanted),
  );
};

/** A param as `presets` lists it. */
export const describeParam = (param: PresetParam) =>
  param.required ? `${param.key} (required)` : param.default ? `${param.key} (default ${param.default})` : param.key;

/** The placeholders a template names: `{dkim}`, `{domain}`. */
export const placeholders = (template: string) =>
  [...template.matchAll(/\{([\w-]+)\}/g)].map((match) => match[1] ?? "");

/** Placeholders every preset has besides its params: the zone's domain, and it with dashes for dots. */
export const BUILT_INS = ["domain", "domain-dashes"] as const;

/**
 * A preset's records for a zone, from the params given: each `{key}` filled
 * in, records whose `when` param is missing (or `unless` param is given) left
 * out. A problem is a message: a param it doesn't take, or one it needs.
 */
export const presetRecords = (
  preset: Preset,
  domain: string,
  given: Readonly<Record<string, string>>,
): { readonly records: ReadonlyArray<DnsRecord> } | { readonly problem: string } => {
  const known = new Set(preset.params.map((param) => param.key));
  const unknown = Object.keys(given).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    const takes =
      preset.params.length > 0 ? `It takes ${preset.params.map(describeParam).join(", ")}` : "It takes none";
    return { problem: `${preset.id} doesn't take --param ${unknown.join(", ")}. ${takes}` };
  }
  const values: Record<string, string> = { domain, "domain-dashes": domain.replace(/\./g, "-") };
  for (const param of preset.params) {
    const value = given[param.key]?.trim() || param.default;
    if (value) values[param.key] = value;
    else if (param.required) return { problem: `${preset.id} needs --param ${param.key}=<${param.description}>` };
  }
  const fill = (template: string) => template.replace(/\{([\w-]+)\}/g, (_, key: string) => values[key] ?? "");
  const records = preset.records
    .filter((record) => record.when === undefined || record.when in values)
    .filter((record) => record.unless === undefined || !(record.unless in values))
    .map(
      (record): DnsRecord => ({
        type: record.type,
        name: fill(record.name) || "@",
        value: fill(record.value),
        ...(record.priority !== undefined ? { priority: record.priority } : {}),
        ...(record.flags !== undefined ? { flags: record.flags } : {}),
        ...(record.tag !== undefined ? { tag: record.tag } : {}),
      }),
    );

  return { records };
};

/** Names and hosts compare without case or a trailing dot; `@` and an empty name are both the apex. */
const host = (name: string) => {
  const bare = name.trim().toLowerCase().replace(/\.$/, "");
  return bare === "@" ? "" : bare;
};

/** TXT values compare as written, without the quotes a zone file adds; every other value as a host. */
const valueText = (record: Pick<DnsRecord, "type" | "value">) =>
  record.type === "TXT" ? record.value.replace(/^"(.*)"$/, "$1") : host(record.value);

/** The zone has this record already: the same type, name and value. */
export const sameRecord = (a: DnsRecord, b: DnsRecord) =>
  a.type === b.type && host(a.name) === host(b.name) && valueText(a) === valueText(b);

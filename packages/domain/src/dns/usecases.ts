/**
 * What you can do with a DNS zone beyond its generated commands, through
 * the `Api` port: say what to set at the registrar, and add a preset's
 * records. A preset adds its records one at a time, in order, each only if
 * the zone hasn't got it; a failure after the first is `Incomplete`, with
 * the records already added.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import type { DnsRecordsPresetInput, DnsZonesExportInput } from "../generated/inputs.ts";
import { notFoundAs, stoppedAt } from "../kernel/errors.ts";
import type { DnsZoneId } from "../kernel/ids.ts";
import { bytesOf, nameserversFromZone, recordFromWire, recordToWire } from "./mapping.ts";
import {
  type DnsPresets,
  type DnsRecord,
  describeParam,
  findPreset,
  type Preset,
  type PresetApplied,
  presetRecords,
  sameRecord,
  type ZoneFile,
} from "./model.ts";

const OBJECT = "DNS zone";

const readZone = (id: DnsZoneId) => read("dns.zones.get", { params: { id } }).pipe(notFoundAs(OBJECT, id));

export const readNameservers = (id: DnsZoneId) => Effect.flatMap(readZone(id), nameserversFromZone);

/** The zone's records as a BIND zone file: in the document, or as a file to write at `out`. */
export const exportZone = (id: DnsZoneId, input: DnsZonesExportInput) =>
  Effect.gen(function* () {
    const [zone, answer] = yield* Effect.all(
      // Replaced by this action, so named at run time: its answer is the file's bytes.
      [readZone(id), read("dns.zones.export", { params: { id } }, Schema.Unknown)],
      { concurrency: "unbounded" },
    );
    const bytes = bytesOf(answer);
    const exported: ZoneFile = {
      zone: id,
      domain: zone.Domain ?? "",
      ...(input.out === undefined ? { zonefile: new TextDecoder().decode(bytes) } : {}),
      files: input.out === undefined ? [] : [{ path: input.out, size: bytes.byteLength, bytes }],
    };
    return exported;
  });

/** A record as messages name it: `MX @ smtp.google.com`. */
const describe = (record: DnsRecord) => `${record.type} ${record.name} ${record.value}`;

/** Add the preset's records the zone hasn't got, in order. */
export const applyPreset = (presets: ReadonlyArray<Preset>, id: DnsZoneId, input: DnsRecordsPresetInput) =>
  Effect.gen(function* () {
    const preset = findPreset(presets, input.preset);
    if (!preset) {
      return yield* new CommandInputError({
        message: `There's no DNS preset called "${input.preset}"`,
        hint: "Run `bunny dns records presets` to see them.",
      });
    }
    const zone = yield* readZone(id);
    const domain = zone.Domain ?? "";
    const filled = presetRecords(preset, domain, input.params ?? {});
    if ("problem" in filled) return yield* new CommandInputError({ message: filled.problem });

    const existing = (zone.Records ?? []).map(recordFromWire);
    const skipped: Array<DnsRecord> = [];
    const wanted: Array<DnsRecord> = [];
    for (const record of filled.records) {
      const known = [...existing, ...wanted].some((other) => sameRecord(other, record));
      (known ? skipped : wanted).push(record);
    }

    const added: Array<DnsRecord> = [];
    for (const record of wanted) {
      yield* run("dns.records.add", { params: { zoneId: id }, body: recordToWire(record) }).pipe(
        Effect.mapError((error) =>
          added.length === 0 ? error : stoppedAt(`Adding ${describe(record)}`, { added: added.map(describe) })(error),
        ),
      );
      added.push(record);
    }

    const applied: PresetApplied = { zone: id, domain, preset: preset.id, added, skipped };
    return applied;
  });

/** Every preset, and the params each takes. */
export const listPresets = (presets: ReadonlyArray<Preset>): DnsPresets =>
  presets.map((preset) => ({
    id: preset.id,
    title: preset.title,
    category: preset.category,
    description: preset.description,
    aliases: [...(preset.aliases ?? [])],
    params: preset.params.map(describeParam),
  }));

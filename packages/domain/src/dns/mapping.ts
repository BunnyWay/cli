/**
 * From the API's DNS zone to what the DNS actions say: the anti-corruption
 * layer. API quirks are named here, once:
 *
 * - A record's `Type` is a number (`4` is MX); the actions speak in names.
 * - The apex is an empty `Name`; the actions say `@`.
 * - A zone without custom nameservers is delegated to bunny.net's two.
 * - The export is the file's bytes, which the client hands over as an
 *   `ArrayBuffer` although its type says `Uint8Array`.
 */
import type { DnsRecordModel, DnsZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { decodeObject } from "../kernel/errors.ts";
import { type DnsRecord, ZoneNameservers } from "./model.ts";

/** `Type`'s values, in order: `RECORD_TYPES[4]` is MX. */
const RECORD_TYPES: ReadonlyArray<string> = [
  "A",
  "AAAA",
  "CNAME",
  "TXT",
  "MX",
  "Redirect",
  "Flatten",
  "PullZone",
  "SRV",
  "CAA",
  "PTR",
  "Script",
  "NS",
  "SVCB",
  "HTTPS",
  "TLSA",
];

/** bunny.net delegates every zone without custom nameservers to these two. */
export const BUNNY_NAMESERVERS = ["kiki.bunny.net", "coco.bunny.net"] as const;

/** A zone's record, as the preset actions compare them. */
export const recordFromWire = (record: DnsRecordModel): DnsRecord => ({
  type: (record.Type === undefined ? undefined : RECORD_TYPES[record.Type]) ?? String(record.Type),
  name: record.Name || "@",
  value: record.Value ?? "",
  ...(record.Priority != null ? { priority: record.Priority } : {}),
});

/** A record as `dns.records.add` takes it: the type by name (the command's codec sends its value), the apex as "". */
export const recordToWire = (record: DnsRecord) => ({
  Type: record.type,
  Name: record.name === "@" ? "" : record.name,
  Value: record.value,
  ...(record.priority !== undefined ? { Priority: record.priority } : {}),
  ...(record.flags !== undefined ? { Flags: record.flags } : {}),
  ...(record.tag !== undefined ? { Tag: record.tag } : {}),
});

const OBJECT = "DNS zone";

export const nameserversFromZone = (zone: DnsZoneModel) => {
  const own = [zone.Nameserver1, zone.Nameserver2].filter((name): name is string => Boolean(name));
  const custom = zone.CustomNameserversEnabled === true && own.length > 0;
  const encoded: typeof ZoneNameservers.Encoded = {
    zone: zone.Id ?? 0,
    domain: zone.Domain ?? "",
    nameservers: custom ? own : [...BUNNY_NAMESERVERS],
    custom,
    detected: zone.NameserversDetected === true,
    ...(zone.NameserversNextCheck ? { nextCheck: zone.NameserversNextCheck.toISOString() } : {}),
  };

  return decodeObject(ZoneNameservers, OBJECT, zone.Id)(encoded);
};

/** The export's answer as bytes, whichever form the client gives it in. */
export const bytesOf = (answer: unknown): Uint8Array =>
  answer instanceof Uint8Array
    ? answer
    : answer instanceof ArrayBuffer
      ? new Uint8Array(answer)
      : new TextEncoder().encode(typeof answer === "string" ? answer : "");

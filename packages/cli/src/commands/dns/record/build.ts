import { UserError } from "@/core/errors.ts";
import type { AddDnsRecordModel } from "../api.ts";
import {
  type DnsRecordTypes,
  RECORD_TYPES,
  recordTypeLabel,
} from "../record-types.ts";

/** The linked resources a PullZone or Script record points at. */
export type RecordLinks = Pick<AddDnsRecordModel, "PullZoneId" | "ScriptId">;

function rejectExtraValues(
  type: DnsRecordTypes,
  values: ReadonlyArray<string>,
  max: number,
  grammar: string,
): void {
  if (values.length <= max) return;
  throw new UserError(
    `${recordTypeLabel(type)} records take ${grammar}; got ${values.length} values.`,
    max === 1
      ? "Run the command once per value to add multiple records."
      : undefined,
  );
}

/** Build the request body from positional values, honouring per-type grammar. */
export function buildRecord(
  type: DnsRecordTypes,
  name: string,
  values: ReadonlyArray<string>,
  links: RecordLinks,
): AddDnsRecordModel {
  const record: AddDnsRecordModel = {
    Type: type,
    Name: name === "@" ? "" : name,
  };

  if (type === RECORD_TYPES.PULLZONE) {
    rejectExtraValues(
      type,
      values,
      0,
      "no positional values (use --pull-zone)",
    );
    if (links.PullZoneId == null)
      throw new UserError("PullZone records require --pull-zone <id>.");
    record.PullZoneId = links.PullZoneId;
    return record;
  }

  if (type === RECORD_TYPES.SCRIPT) {
    rejectExtraValues(type, values, 0, "no positional values (use --script)");
    if (links.ScriptId == null)
      throw new UserError("Script records require --script <id>.");
    record.ScriptId = links.ScriptId;
    return record;
  }

  if (type === RECORD_TYPES.MX) {
    rejectExtraValues(type, values, 2, "<value> <priority>");
    const [value, priority] = values;
    if (!value) throw new UserError("MX records require <value> <priority>.");
    record.Value = value;
    record.Priority = Number(priority ?? 0);
    return record;
  }

  if (type === RECORD_TYPES.SRV) {
    rejectExtraValues(type, values, 4, "<priority> <weight> <port> <target>");
    const [priority, weight, port, target] = values;
    if (!target)
      throw new UserError(
        "SRV records require <priority> <weight> <port> <target>.",
      );
    record.Priority = Number(priority ?? 0);
    record.Weight = Number(weight ?? 0);
    record.Port = Number(port ?? 0);
    record.Value = target;
    return record;
  }

  if (type === RECORD_TYPES.CAA) {
    rejectExtraValues(type, values, 3, "<flags> <tag> <value>");
    let flags: string | undefined;
    let tag: string | undefined;
    let value: string | undefined;
    if (values.length === 1) {
      const match = values[0]?.match(/^(\d+)\s+(\S+)\s+"?([^"]*)"?$/);
      if (!match)
        throw new UserError(
          "CAA value must be like: '0 issue \"example.com\"'.",
        );
      [, flags, tag, value] = match;
    } else {
      [flags, tag, value] = values;
    }
    if (!value)
      throw new UserError("CAA records require <flags> <tag> <value>.");
    record.Flags = Number(flags ?? 0);
    record.Tag = tag;
    record.Value = value;
    return record;
  }

  rejectExtraValues(type, values, 1, "a single value");
  const [value] = values;
  if (!value) throw new UserError("A record value is required.");
  record.Value = value;
  return record;
}

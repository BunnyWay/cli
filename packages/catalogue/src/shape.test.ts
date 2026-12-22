import { describe, expect, test } from "vitest";
import spec from "../../../specs/core.json" with { type: "json" };
import { findCommand } from "./catalogue.ts";
import { shape } from "./shape.ts";

type Schema = { type?: string; $ref?: string; items?: Schema; oneOf?: Schema[]; properties?: Record<string, Schema> };
const schemas = spec.components.schemas as unknown as Record<string, Schema>;

/** A model instance with every field filled, the way a busy real account looks. */
const sample = (schema: Schema, depth = 0): unknown => {
  const ref = schema.$ref ?? schema.oneOf?.[0]?.$ref;
  if (ref) {
    return sample(schemas[ref.split("/").at(-1) as string] ?? {}, depth);
  }
  if (schema.properties) {
    return depth > 2
      ? {}
      : Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [key, sample(child, depth + 1)]));
  }
  switch (schema.type) {
    case "array":
      return depth > 2 ? [] : [sample(schema.items ?? {}, depth + 1), sample(schema.items ?? {}, depth + 1)];
    case "string":
      return "sample-value";
    case "boolean":
      return false;
    case "integer":
    case "number":
      return 0;
    default:
      return null;
  }
};

const pullZone = (id: number) => ({ ...(sample({ $ref: "PullZoneModel" }) as object), Id: id, Name: `zone-${id}` });
const agent = { limit: 25, redact: "always" } as const;

const command = (id: string) => {
  const meta = findCommand(id);
  if (!meta) throw new Error(`no command ${id}`);

  return meta;
};

describe("shape", () => {
  const list = command("pullzones.list");
  const zones = Array.from({ length: 50 }, (_, index) => pullZone(index + 1));

  test("projects each item to the default view", () => {
    const [first] = shape(list, zones) as Array<Record<string, unknown>>;

    expect(Object.keys(first ?? {}).sort()).toEqual(
      [
        "Id",
        "Name",
        "Type",
        "Enabled",
        "OriginType",
        "OriginUrl",
        "StorageZoneId",
        "EdgeScriptId",
        "Hostnames",
        "MonthlyBandwidthUsed",
      ].sort(),
    );
    expect(first).toHaveProperty("Hostnames.0", {
      Value: "sample-value",
      HasCertificate: false,
      ForceSSL: false,
    });
    expect((first?.Hostnames as Array<object> | undefined)?.[0]).toEqual({
      Value: "sample-value",
      HasCertificate: false,
      ForceSSL: false,
    });
  });

  test("caps lists for agents and says how many were left out", () => {
    const page = shape(list, zones, agent) as { Items: unknown[]; Returned: number; TotalItems: number };

    expect(page.Items).toHaveLength(25);
    expect(page.Returned).toBe(25);
    expect(page.TotalItems).toBe(50);
  });

  test("drops secret fields, asked for or not, unless `unasked` allows them by name", () => {
    const get = command("pullzones.get");
    const zone = pullZone(1);

    expect(shape(get, zone, { ...agent, fields: ["Id", "Hostnames"] })).not.toHaveProperty(
      "Hostnames.0.CertificateKey",
    );
    expect(shape(get, zone, { ...agent, fields: ["Id", "ZoneSecurityKey"] })).toEqual({ Id: 1 });
    expect(shape(get, zone, { ...agent, redact: "unasked", fields: ["Id", "ZoneSecurityKey"] })).toEqual({
      Id: 1,
      ZoneSecurityKey: "sample-value",
    });
  });

  test("projects page items and keeps the page fields", () => {
    const records = command("dns.records.list");
    const page = { CurrentPage: 1, TotalItems: 2, HasMoreItems: false, Items: [sample({ $ref: "DnsRecordModel" })] };
    const shaped = shape(records, page) as { Items: Array<Record<string, unknown>>; HasMoreItems: boolean };

    expect(shaped.HasMoreItems).toBe(false);
    expect(Object.keys(shaped.Items[0] ?? {})).toEqual(expect.arrayContaining(["Id", "Type", "Name", "Value", "Ttl"]));
    expect(shaped.Items[0]).not.toHaveProperty("GeolocationInfo");
  });

  test("strips nulls and empties but keeps false and 0", () => {
    const get = command("pullzones.get");

    expect(shape(get, { Id: 0, Name: "", Enabled: false, OriginUrl: null, Hostnames: [] })).toEqual({
      Id: 0,
      Enabled: false,
    });
  });

  test("full returns the whole response, its secret fields by the same rule", () => {
    const [zone] = shape(list, zones, { ...agent, full: true }) as Array<Record<string, unknown>>;
    expect(zone).toHaveProperty("EnableLogging");
    expect(zone).not.toHaveProperty("ZoneSecurityKey");
    expect(shape(list, zones, { ...agent, redact: "unasked", full: true })).toBe(zones);
    expect(shape(list, zones, { full: true })).toBe(zones);
  });

  test("a default pull zone list is a small fraction of the raw response", () => {
    const raw = JSON.stringify(zones.slice(0, 25));
    const shaped = JSON.stringify(shape(list, zones, agent));

    console.log(`25 pull zones: raw ${raw.length} bytes, shaped ${shaped.length} bytes`);
    expect(shaped.length).toBeLessThan(raw.length / 10);
  });
});

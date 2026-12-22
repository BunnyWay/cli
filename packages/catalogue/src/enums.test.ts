import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { Catalogue, findCommand } from "./catalogue.ts";
import { type EnumPaths, mapEnums, toName, toValue } from "./enums.ts";
import { buildInput } from "./operation.ts";
import { shape } from "./shape.ts";

const command = (id: string) => {
  const meta = findCommand(id);
  if (!meta) throw new Error(`no command ${id}`);

  return meta;
};

const dnsRecordType = Catalogue.enums.DnsRecordModel?.Type;

describe("enums", () => {
  const all: Array<[string, EnumPaths]> = [
    ...Object.entries(Catalogue.enums),
    ...Catalogue.commands.flatMap((meta) =>
      meta.body?.enums ? [[meta.id, meta.body.enums] as [string, EnumPaths]] : [],
    ),
  ];

  test.each(all)("%s round-trips every value through its name", (_, paths) => {
    for (const meta of Object.values(paths)) {
      expect(meta.names).toHaveLength(meta.values.length);
      for (const [index, value] of meta.values.entries()) {
        const name = toName(meta, value);

        expect(name).toBe(meta.names[index]);
        expect(toValue(meta, name)).toBe(value);
      }
    }
  });

  test("names match loosely and unknown values pass through", () => {
    if (!dnsRecordType) throw new Error("DnsRecordModel.Type missing");

    expect(toValue(dnsRecordType, "cname")).toBe(2);
    expect(toValue(dnsRecordType, "Pull Zone")).toBe(7);
    expect(toValue(dnsRecordType, "pull-zone")).toBe(7);
    expect(toValue(dnsRecordType, "2")).toBe(2);
    expect(toValue(dnsRecordType, "NOPE")).toBe("NOPE");
    expect(toName(dnsRecordType, 99)).toBe(99);
  });

  test("responses show names, full keeps numbers", () => {
    const records = command("dns.records.list");
    const page = { CurrentPage: 1, TotalItems: 1, HasMoreItems: false, Items: [{ Id: 1, Type: 2, Name: "www" }] };

    expect(shape(records, page)).toMatchObject({ Items: [{ Type: "CNAME" }] });
    expect(shape(records, page, { full: true })).toMatchObject({ Items: [{ Type: 2 }] });
  });

  test("nested response enums are named", () => {
    const get = command("pullzones.get");
    const zone = { Id: 1, Type: 1, EdgeRules: [{ ActionType: 0, TriggerMatchingType: 1 }] };

    expect(shape(get, zone, { fields: ["Type", "EdgeRules"] })).toEqual({
      Type: "Volume",
      EdgeRules: [{ ActionType: "ForceSSL", TriggerMatchingType: "MatchAll" }],
    });
  });

  test("names are accepted anywhere in a request body", () => {
    const create = command("dns.zones.create");
    const input = Effect.runSync(
      buildInput(create, {
        params: {},
        body: { Domain: "example.com", Records: [{ Type: "cname", Name: "www", SmartRoutingType: "Latency" }] },
      }),
    );

    expect(input).toEqual({
      body: { Domain: "example.com", Records: [{ Type: 2, Name: "www", SmartRoutingType: 1 }] },
    });
  });

  test("query parameter enums accept names", () => {
    const list = command("dns.zones.list");
    const input = Effect.runSync(buildInput(list, { params: { view: "lite" } }));

    expect(input).toEqual({ query: { view: 1 } });
  });

  test("mapEnums leaves values without enum paths alone", () => {
    expect(mapEnums({ Type: 2 }, undefined, toName)).toEqual({ Type: 2 });
  });
});

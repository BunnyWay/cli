/**
 * The generator's checks on the specs, and on overlay entries keyed by spec
 * names, over small made-up specs.
 */
import { describe, expect, test } from "vitest";
import {
  apiKeyWay,
  checkOperationIds,
  checkOverlayNames,
  checkPathTaken,
  checkSchemaClash,
  checkUndeclaredNulls,
  checkViews,
  fail,
  type Spec,
  specNames,
} from "./spec.ts";

const spec = (rest: Partial<Spec> = {}): Spec => ({
  info: { version: "1" },
  paths: {},
  components: { schemas: {} },
  ...rest,
});

describe("fail", () => {
  test("throws the first problem, and nothing without one", () => {
    expect(() => fail([])).not.toThrow();
    expect(() => fail(["first", "second"])).toThrow(/^first$/);
  });
});

describe("operations without an operationId", () => {
  const paths: Spec["paths"] = {
    "/apps/{appId}/exec": { post: { operationId: "" } },
    "/apps": { get: { operationId: "Apps_List" } },
  };

  test("pass when hidden by method and path", () => {
    expect(checkOperationIds("containers", paths, new Set(["POST /apps/{appId}/exec"]))).toEqual([]);
  });

  test("fail otherwise, saying how to hide one", () => {
    expect(checkOperationIds("containers", paths, new Set())).toEqual([
      'containers: POST /apps/{appId}/exec has no operationId. Give it one in the spec, or hide it in the product\'s overlay: hidden: ["POST /apps/{appId}/exec"]',
    ]);
  });
});

describe("merging specs", () => {
  test("a path two specs define fails", () => {
    expect(checkPathTaken("compute", "/compute/script", {})).toEqual([]);
    expect(checkPathTaken("compute", "/compute/script", { "/compute/script": {} })).toEqual([
      "compute path /compute/script is already defined",
    ]);
  });

  test("a spec without a client can't take another's schema under the same name with another shape", () => {
    const mine = { type: "object", properties: { Message: { type: "string" } } };
    const theirs = { type: "object", properties: { Error: { type: "string" } } };
    expect(checkSchemaClash("stream", "ApiError", mine, undefined, false)).toEqual([]);
    expect(checkSchemaClash("stream", "ApiError", mine, { ...mine }, false)).toEqual([]);
    expect(checkSchemaClash("core", "ApiError", mine, theirs, true)).toEqual([]);
    expect(checkSchemaClash("stream", "ApiError", mine, theirs, false)).toEqual([
      "stream schema ApiError clashes with another spec's ApiError",
    ]);
  });
});

describe("how the generic executor sends an API's key", () => {
  const schemes = {
    AccessKey: { type: "apiKey", in: "header", name: "AccessKey" },
    Query: { type: "apiKey", in: "query", name: "key" },
  };

  test("one apiKey scheme in use is the way", () => {
    expect(
      apiKeyWay(
        "stream",
        spec({ security: [{ AccessKey: [] }], components: { schemas: {}, securitySchemes: schemes } }),
      ),
    ).toEqual({ in: "header", name: "AccessKey" });
  });

  test("none, or two, fail", () => {
    expect(apiKeyWay("stream", spec())).toEqual({
      problem: "stream: the generic executor sends one API key, but the spec's security says nothing",
    });
    const both = spec({
      security: [{ AccessKey: [] }],
      paths: { "/x": { get: { operationId: "X", security: [{ Query: [] }] } } },
      components: { schemas: {}, securitySchemes: schemes },
    });
    expect(apiKeyWay("stream", both)).toEqual({
      problem:
        "stream: the generic executor sends one API key, but the spec's security says header:AccessKey, query:key",
    });
  });
});

describe("undeclaredNulls", () => {
  const schemas = {
    VideoModel: { properties: { title: { type: "string" }, fixed: { type: "string", nullable: true } } },
  };

  test("a field the spec declares as never null passes", () => {
    expect(checkUndeclaredNulls(schemas, ["VideoModel.title"])).toEqual([]);
  });

  test("a field no schema has fails", () => {
    expect(checkUndeclaredNulls(schemas, ["VideoModel.gone"])).toEqual([
      'undeclaredNulls names "VideoModel.gone", which no schema in the spec has',
    ]);
  });

  test("a field the spec has since made nullable fails, so the workaround goes", () => {
    expect(checkUndeclaredNulls(schemas, ["VideoModel.fixed"])).toEqual([
      'undeclaredNulls names "VideoModel.fixed", which the spec now says is nullable: drop it',
    ]);
  });
});

describe("views", () => {
  const schemas = {
    PullZoneModel: {
      properties: {
        Name: { type: "string" },
        Hostnames: { type: "array", items: { $ref: "#/components/schemas/HostnameModel" } },
      },
    },
    HostnameModel: { properties: { Value: { type: "string" } } },
  };

  test("fields, and dotted paths through arrays of models, pass", () => {
    expect(checkViews(schemas, { PullZoneModel: ["Name", "Hostnames.Value"] })).toEqual([]);
  });

  test("a field the model doesn't have fails, naming the segment", () => {
    expect(checkViews(schemas, { PullZoneModel: ["Hostnames.Name"] })).toEqual([
      'views.PullZoneModel names "Hostnames.Name", but HostnameModel has no "Name"',
    ]);
    expect(checkViews(schemas, { PullZoneModel: ["Hostname.Value"] })).toEqual([
      'views.PullZoneModel names "Hostname.Value", but PullZoneModel has no "Hostname"',
    ]);
  });
});

describe("overlay entries keyed by spec names", () => {
  const names = specNames(
    spec({
      paths: {
        "/dnszone": { get: { operationId: "DnsZone_List", tags: ["DNS Zone"] } },
        "/close": { post: { operationId: "Account_Close", tags: ["Account"] } },
      },
      components: { schemas: { DnsZoneModel: { properties: { Domain: {}, AccessKey: {} } } } },
    }),
  );
  const valid = {
    hidden: new Set(["Account_Close", "POST /apps/{appId}/exec"]),
    unnamedHidden: new Set(["POST /apps/{appId}/exec"]),
    commands: { DnsZone_List: "dns zones list" },
    unnamed: new Map<string, string>(),
    groups: { "DNS Zone": {} },
    secretFields: ["AccessKey"],
    withheldFields: ["Domain"],
    undeclaredSecretFields: ["ReadOnlyKey"],
  };

  test("specNames reads operationIds, tags and every property name", () => {
    expect([...names.operationIds]).toEqual(["DnsZone_List", "Account_Close"]);
    expect([...names.tags]).toEqual(["DNS Zone", "Account"]);
    expect(names.properties.has("Domain")).toBe(true);
  });

  test("entries the spec has pass", () => {
    expect(checkOverlayNames(names, valid)).toEqual([]);
  });

  test("a hidden operation that's gone fails, so it can't quietly come back", () => {
    expect(checkOverlayNames(names, { ...valid, hidden: new Set(["Account_Closed"]) })).toEqual([
      'hidden names "Account_Closed", which is not an operation in the spec',
    ]);
  });

  test("a named operation that's gone fails", () => {
    expect(checkOverlayNames(names, { ...valid, commands: { DnsZone_Lists: "dns zones list" } })).toEqual([
      'commands names "DnsZone_Lists", which is not an operation in the spec',
    ]);
  });

  test("an unnamed entry must be an operation, and not a hidden one", () => {
    expect(checkOverlayNames(names, { ...valid, unnamed: new Map([["Gone", "dns.ts"]]) })).toEqual([
      'dns.ts: unnamed lists "Gone", which is not an operation in the spec',
    ]);
    expect(checkOverlayNames(names, { ...valid, unnamed: new Map([["Account_Close", "account.ts"]]) })).toEqual([
      'account.ts: unnamed lists "Account_Close", which is hidden: remove it from unnamed',
    ]);
  });

  test("a group's tag must be used", () => {
    expect(checkOverlayNames(names, { ...valid, groups: { "DNS Zones": {} } })).toEqual([
      'groups names tag "DNS Zones", which no operation in the spec uses',
    ]);
  });

  test("secret and withheld fields must be in some schema", () => {
    expect(checkOverlayNames(names, { ...valid, secretFields: ["ApiKey"], withheldFields: ["Script"] })).toEqual([
      'secretFields names "ApiKey", which no schema in the spec has',
      'withheldFields names "Script", which no schema in the spec has',
    ]);
  });

  test("an undeclared secret the spec now declares fails: it moves to secretFields", () => {
    expect(checkOverlayNames(names, { ...valid, undeclaredSecretFields: ["AccessKey"] })).toEqual([
      'undeclaredSecretFields names "AccessKey", which the spec now declares: move it to secretFields',
    ]);
  });
});

/**
 * Id brands and what the overlay builds on them (`idAliases`, `dashboard`,
 * `idLookups`, `resourceKeys`), over made-up commands.
 */
import type { ApiMeta, IdBrand } from "@bunny.net/ir";
import { describe, expect, test } from "vitest";
import { command, param } from "./fixtures.ts";
import {
  attachLookups,
  brandIds,
  checkDashboard,
  checkIdAliases,
  checkIdLookups,
  checkResourceKeys,
  resourceKeys,
} from "./ids.ts";

const none = { idAliases: {}, dashboard: {} };

describe("id brands", () => {
  const zones = [
    command("dns.zones.get", { httpPath: "/dnszone/{id}", params: [param("id", { type: "integer" })] }),
    command("dns.records.delete", {
      method: "DELETE",
      httpPath: "/dnszone/{zoneId}/records/{id}",
      params: [param("zoneId", { type: "integer" }), param("id", { type: "integer" })],
    }),
  ];
  const schemas = { DnsZoneModel: {}, DnsRecordModel: {} };

  test("are named after the resource, cased like the spec's models", () => {
    const { brands, commands } = brandIds(zones, schemas, none);
    expect(brands).toEqual([
      { name: "DnsRecordId", type: "integer" },
      { name: "DnsZoneId", type: "integer" },
    ]);
    expect(commands[1]?.params.map((each) => each.brand)).toEqual(["DnsZoneId", "DnsRecordId"]);
  });

  test("one name, two types fails", () => {
    const text = command("dns.zones.export", { httpPath: "/dnszone/{id}/export", params: [param("id")] });
    expect(() => brandIds([...zones, text], schemas, none)).toThrow(
      "dns.zones.export: {id} would be a string DnsZoneId, but DnsZoneId is a integer",
    );
  });

  test("idAliases joins two specs' names, and dashboard pages attach to brands", () => {
    const library = command("videos.list", {
      httpPath: "/library/{libraryId}/videos",
      params: [param("libraryId", { type: "integer" })],
    });
    const core = command("libraries.get", {
      httpPath: "/videolibrary/{id}",
      params: [param("id", { type: "integer" })],
    });
    const { brands } = brandIds(
      [library, core],
      { VideoLibraryModel: {} },
      {
        idAliases: { LibraryId: "VideoLibraryId" },
        dashboard: { VideoLibraryId: "/stream/{id}" },
      },
    );
    expect(brands).toEqual([{ name: "VideoLibraryId", type: "integer", dashboard: "/stream/{id}" }]);
    expect(() =>
      brandIds([library, core], { VideoLibraryModel: {} }, { idAliases: {}, dashboard: { Gone: "/x/{id}" } }),
    ).toThrow('dashboard names "Gone", which no command takes as an id');
  });

  test("an alias no parameter is derived as any more fails, and so does one to a brand no parameter is", () => {
    expect(
      checkIdAliases({ LibraryId: "VideoLibraryId" }, new Set(["LibraryId"]), new Set(["LibraryId", "VideoLibraryId"])),
    ).toEqual([]);
    expect(checkIdAliases({ LibraryId: "VideoLibraryId" }, new Set(), new Set(["VideoLibraryId"]))).toEqual([
      'idAliases names "LibraryId", which no id parameter is branded as any more',
    ]);
    expect(checkIdAliases({ LibraryId: "VideoLibId" }, new Set(["LibraryId"]), new Set(["LibraryId"]))).toEqual([
      'idAliases maps LibraryId to "VideoLibId", which no other id parameter is',
    ]);
  });

  test("a dashboard page is a path with {id}, for a brand a command takes", () => {
    const brands = new Set(["PullZoneId"]);
    expect(checkDashboard({ PullZoneId: "/cdn/{id}/general" }, brands)).toEqual([]);
    expect(checkDashboard({ ZoneId: "/cdn/{id}" }, brands)).toEqual([
      'dashboard names "ZoneId", which no command takes as an id',
    ]);
    expect(checkDashboard({ PullZoneId: "/cdn" }, brands)).toEqual([
      'dashboard["PullZoneId"] is "/cdn": a path on the dashboard with {id} where the id goes',
    ]);
  });
});

describe("idLookups", () => {
  const schemas = { DnsZoneModel: { properties: { Id: {}, Domain: {} } } };
  const list = command("dns.zones.list", {
    httpPath: "/dnszone",
    params: [param("search", { in: "query", required: false })],
    response: { shape: "page", model: "DnsZoneModel" },
  });
  const get = command("dns.zones.get", {
    httpPath: "/dnszone/{id}",
    params: [param("id", { type: "integer", brand: "DnsZoneId" })],
    response: { shape: "item", model: "DnsZoneModel" },
  });
  const commands = [list, get];
  const brands: Array<IdBrand> = [{ name: "DnsZoneId", type: "integer" }];
  const lookup = { from: "dns.zones.list", name: "Domain" };

  test("a list from the top whose rows have the name and id, listing the brand, passes and attaches", () => {
    expect(checkIdLookups({ DnsZoneId: lookup }, brands, commands, schemas)).toEqual([]);
    expect(attachLookups(brands, { DnsZoneId: lookup }, commands, schemas)).toEqual([
      {
        name: "DnsZoneId",
        type: "integer",
        lookup: { from: "dns.zones.list", name: "Domain", value: "Id", search: "search", noun: "dns zone" },
      },
    ]);
  });

  test("a brand no parameter takes fails", () => {
    expect(checkIdLookups({ ZoneId: lookup }, brands, commands, schemas)).toEqual([
      "idLookups.ZoneId: no id parameter is branded ZoneId",
    ]);
  });

  test("from must be a list command", () => {
    expect(checkIdLookups({ DnsZoneId: { ...lookup, from: "dns.zones.get" } }, brands, commands, schemas)).toEqual([
      'idLookups.DnsZoneId.from "dns.zones.get" is not a list command',
    ]);
  });

  test("from can't take path parameters", () => {
    const nested = command("dns.records.list", {
      httpPath: "/dnszone/{zoneId}/records",
      params: [param("zoneId")],
      response: { shape: "list", model: "DnsZoneModel" },
    });
    expect(
      checkIdLookups({ DnsZoneId: { ...lookup, from: "dns.records.list" } }, brands, [...commands, nested], schemas),
    ).toEqual(['idLookups.DnsZoneId.from "dns.records.list" takes path parameters; a lookup lists from the top']);
  });

  test("the rows must have the name and the id", () => {
    expect(checkIdLookups({ DnsZoneId: { ...lookup, name: "Name" } }, brands, commands, schemas)).toEqual([
      'idLookups.DnsZoneId: dns.zones.list\'s rows (DnsZoneModel) have no "Name"',
    ]);
    expect(checkIdLookups({ DnsZoneId: { ...lookup, value: "id" } }, brands, commands, schemas)).toEqual([
      'idLookups.DnsZoneId: dns.zones.list\'s rows (DnsZoneModel) have no "id"',
    ]);
  });

  test("the list must be of the brand's resource", () => {
    expect(checkIdLookups({ DnsZoneId: lookup }, brands, [list], schemas)).toEqual([
      'idLookups.DnsZoneId.from "dns.zones.list" doesn\'t list DnsZoneIds: no GET /dnszone/{id} takes a DnsZoneId',
    ]);
  });

  test("an integer brand has no idPattern", () => {
    expect(checkIdLookups({ DnsZoneId: { ...lookup, idPattern: "^\\d+$" } }, brands, commands, schemas)).toEqual([
      "idLookups.DnsZoneId: DnsZoneId is a whole number, which is always an id; drop idPattern",
    ]);
  });
});

describe("resourceKeys", () => {
  const schemas = { VideoLibraryModel: { properties: { Id: {}, ApiKey: {} } } };
  const apis: Record<string, ApiMeta> = {
    core: { baseUrl: "https://api.bunny.net", clientPackage: "@bunny.net/api-client-effect-v4-core" },
    stream: { baseUrl: "https://video.bunnycdn.com", auth: { in: "header", name: "AccessKey" } },
  };
  const from = command("stream.libraries.get", {
    httpPath: "/videolibrary/{id}",
    params: [param("id", { type: "integer", brand: "VideoLibraryId" })],
    response: { shape: "item", model: "VideoLibraryModel" },
  });
  const videos = command("stream.videos.list", {
    client: "stream",
    httpPath: "/library/{libraryId}/videos",
    params: [param("libraryId", { type: "integer", brand: "VideoLibraryId" })],
  });
  const oembed = command("stream.oembed", { client: "stream", anonymous: true });
  const key = { param: "libraryId", from: "stream.libraries.get", field: "ApiKey", description: "The library's key" };
  const context = { apis, commands: [from, videos, oembed], schemas, secretFields: ["ApiKey"] };

  test("a key read with the account key, by the id every command takes, passes and joins its API", () => {
    expect(checkResourceKeys({ stream: key }, context)).toEqual([]);
    expect(resourceKeys({ stream: key }, context).stream).toEqual({
      ...apis.stream,
      key: { ...key, fromParam: "id", brand: "VideoLibraryId" },
    });
  });

  test("the API is a spec without a generated client", () => {
    expect(checkResourceKeys({ video: key }, context)).toEqual(['resourceKeys.video: there\'s no spec "video"']);
    expect(checkResourceKeys({ core: key }, context)).toEqual([
      "resourceKeys.core: only the generic executor sends per-resource keys, and core has a generated client",
    ]);
  });

  test("from is a read of another API, by exactly one id", () => {
    expect(checkResourceKeys({ stream: { ...key, from: "stream.videos.list" } }, context)).toEqual([
      'resourceKeys.stream.from "stream.videos.list" is not a read command of another API (the key is read with the account key)',
    ]);
    const two = command("stream.libraries.key", {
      params: [param("id"), param("keyId")],
      response: { shape: "item", model: "VideoLibraryModel" },
    });
    expect(
      checkResourceKeys({ stream: { ...key, from: "stream.libraries.key" } }, { ...context, commands: [two, videos] }),
    ).toEqual(['resourceKeys.stream.from "stream.libraries.key" needs exactly one path parameter, the resource\'s id']);
  });

  test("field is in from's response, and a secret", () => {
    expect(checkResourceKeys({ stream: { ...key, field: "Key" } }, context)).toEqual([
      "resourceKeys.stream.field \"Key\" isn't in stream.libraries.get's response (VideoLibraryModel)",
    ]);
    expect(checkResourceKeys({ stream: key }, { ...context, secretFields: [] })).toEqual([
      'resourceKeys.stream.field "ApiKey" must be in secretFields, so it\'s never shown or traced',
    ]);
  });

  test("every command of the API but the anonymous ones picks its key by param, as the same brand", () => {
    const orphan = command("stream.collections.list", { client: "stream" });
    expect(checkResourceKeys({ stream: key }, { ...context, commands: [from, videos, orphan] })).toEqual([
      'resourceKeys.stream: stream.collections.list has no "libraryId" to pick a key with. Hide it in the overlay.',
    ]);
    const unbranded = command("stream.videos.list", { ...videos, params: [param("libraryId", { type: "integer" })] });
    expect(checkResourceKeys({ stream: key }, { ...context, commands: [from, unbranded] })).toEqual([
      "resourceKeys.stream: stream.videos.list takes {libraryId} as no brand, but stream.libraries.get reads keys by VideoLibraryId. Join them in idAliases.",
    ]);
    const plain = command("stream.libraries.get", { ...from, params: [param("id", { type: "integer" })] });
    expect(checkResourceKeys({ stream: key }, { ...context, commands: [plain, videos] })).toEqual([
      'resourceKeys.stream.from "stream.libraries.get" takes {id} without an id brand',
    ]);
  });
});

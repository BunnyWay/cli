/**
 * The generator's checks on commands: groups, bodies, names, flags, MCP
 * tool names and the overlay entries naming a command, over made-up ones.
 */
import { MAX_BODY_FIELDS, MAX_TOOL_NAME } from "@bunny.net/ir";
import { describe, expect, test } from "vitest";
import { namingProblems } from "../naming.ts";
import {
  checkActionFlags,
  checkBodyFields,
  checkChangingReads,
  checkChoicesFrom,
  checkCommandLists,
  checkDestructive,
  checkDuplicateCommand,
  checkFlagClashes,
  checkFlagRenames,
  checkGroup,
  checkIdempotent,
  checkPrompts,
  checkSections,
  checkToolNames,
  checkUndeclaredRequestBodies,
  namingGate,
} from "./commands.ts";
import { body, command, field, param } from "./fixtures.ts";

describe("groups", () => {
  const scripts = {
    name: "scripts",
    description: "Edge Scripts",
    docs: "https://docs.bunny.net/scripting",
    dashboard: "/scripts",
  };

  test("an https docs URL and a dashboard path pass, and so does a second tag agreeing", () => {
    expect(checkGroup(scripts, undefined)).toEqual([]);
    expect(checkGroup(scripts, scripts)).toEqual([]);
  });

  test("docs that aren't an https URL fail", () => {
    expect(checkGroup({ ...scripts, docs: "docs.bunny.net" }, undefined)).toEqual([
      'groups "scripts": docs "docs.bunny.net" isn\'t an https URL',
    ]);
  });

  test("a dashboard that isn't a plain path fails", () => {
    expect(checkGroup({ ...scripts, dashboard: "/scripts/{id}" }, undefined)).toEqual([
      'groups "scripts": dashboard "/scripts/{id}" isn\'t a path on the dashboard, like /scripts',
    ]);
  });

  test("two tags of one group giving different pages fail", () => {
    expect(checkGroup(scripts, { ...scripts, dashboard: "/edge-scripts" })).toEqual([
      'groups "scripts": two of its tags give different dashboard (/edge-scripts, /scripts): declare the group once and share it',
    ]);
  });
});

describe("bodyFields", () => {
  const properties = { Name: {}, Type: {}, OriginUrl: {} };
  const required = new Set(["Name"]);
  const base = { id: "pullzones.add", properties, required, common: undefined, owner: "cdn.ts", ask: [] };

  test("a small body needs no entry, and an entry naming optional fields passes", () => {
    expect(checkBodyFields(base)).toEqual([]);
    expect(checkBodyFields({ ...base, common: ["Type"] })).toEqual([]);
  });

  test("an entry naming a field the body doesn't have fails", () => {
    expect(checkBodyFields({ ...base, common: ["Origin"] })).toEqual([
      'bodyFields["pullzones.add"] names "Origin", which the request body does not have',
    ]);
  });

  test("an entry naming a required field fails: it's always shown", () => {
    expect(checkBodyFields({ ...base, common: ["Name"] })).toEqual([
      'bodyFields["pullzones.add"] names "Name", which is required, so always shown',
    ]);
  });

  test(`a body over ${MAX_BODY_FIELDS} fields needs an entry, and the message names the file`, () => {
    const big = Object.fromEntries(Array.from({ length: MAX_BODY_FIELDS + 1 }, (_, index) => [`Field${index}`, {}]));
    expect(checkBodyFields({ ...base, id: "pullzones.update", properties: big })).toEqual([
      `pullzones.update's body has ${MAX_BODY_FIELDS + 1} fields, so it would have a flag for each. List the ones people set in generator/overlay/cdn.ts: bodyFields: { "pullzones.update": ["Name", ...] }. The rest stay reachable through --body, and settings people change often belong in a settings group.`,
    ]);
    expect(checkBodyFields({ ...base, id: "x.update", properties: big, owner: "" })[0]).toContain(
      "in its product's overlay file: bodyFields",
    );
    const exactly = Object.fromEntries(Array.from({ length: MAX_BODY_FIELDS }, (_, index) => [`Field${index}`, {}]));
    expect(checkBodyFields({ ...base, properties: exactly })).toEqual([]);
  });

  test("with an entry, a prompted field it leaves out fails: it has no flag", () => {
    expect(checkBodyFields({ ...base, common: ["Type"], ask: ["Name", "Type"] })).toEqual([]);
    expect(checkBodyFields({ ...base, common: ["Type"], ask: [{ field: "OriginUrl" }] })).toEqual([
      'prompts["pullzones.add"] asks for "OriginUrl", which has no flag: add it to bodyFields["pullzones.add"]',
    ]);
  });
});

describe("command names", () => {
  test("two operations at one command fail", () => {
    const commands = [command("dns.zones.list")];
    expect(checkDuplicateCommand(commands, ["dns", "zones", "get"], "DnsZone_Get")).toEqual([]);
    expect(checkDuplicateCommand(commands, ["dns", "zones", "list"], "DnsZone_Index")).toEqual([
      'Duplicate command "dns zones list" for DnsZone_Index. Name it in the overlay.',
    ]);
  });

  test("the naming gate passes named and allowlisted operations, and fails with every unnamed one", () => {
    const derived = [
      { operationId: "DnsZone_Stats", tag: "DNS Zone", path: ["dns", "get-dns-query-statistics"], owner: "dns.ts" },
    ];
    expect(namingGate(namingProblems(derived, new Map([["DnsZone_Stats", "dns.ts"]]), new Set()))).toEqual([]);
    const [problem] = namingGate(namingProblems(derived, new Map(), new Set()));
    expect(problem).toMatch(/^1 naming problem \(see docs\/overlay\.md, "Name a command"\):\n- DnsZone_Stats/);
    expect(problem).toContain("generator/overlay/dns.ts");
    expect(namingGate(["a", "b"])).toEqual(['2 naming problems (see docs/overlay.md, "Name a command"):\n- a\n- b']);
  });
});

describe("flags", () => {
  const records = command("dns.records.add", {
    method: "PUT",
    params: [param("zoneId"), param("type", { in: "query", required: false })],
    body: body([field("Type"), field("Value")]),
  });

  test("a rename of an input the command has, to a new name, passes", () => {
    expect(checkFlagRenames([records], { "dns.records.add": { type: "record-type" } })).toEqual([]);
  });

  test("a rename for a command that isn't one fails", () => {
    expect(checkFlagRenames([records], { "dns.record.add": { type: "x" } })).toEqual([
      'flags names "dns.record.add", which is not a command',
    ]);
  });

  test("a rename of an input the command doesn't have, or to its own name, fails", () => {
    expect(checkFlagRenames([records], { "dns.records.add": { Ttl: "ttl-seconds" } })).toEqual([
      'flags["dns.records.add"] renames "Ttl", which is not an input of dns.records.add',
    ]);
    expect(checkFlagRenames([records], { "dns.records.add": { Value: "value" } })).toEqual([
      'flags["dns.records.add"] renames "Value" to its own name',
    ]);
  });

  test("distinct flags pass; a path parameter isn't a flag", () => {
    const renamed = command("dns.records.add", {
      ...records,
      params: [param("zoneId"), param("type", { in: "query", required: false, flag: "record-type" })],
    });
    expect(checkFlagClashes([renamed])).toEqual([]);
    expect(checkFlagClashes([command("x.get", { params: [param("help")] })])).toEqual([]);
  });

  test("two inputs becoming one flag fail, with the rename to make", () => {
    expect(checkFlagClashes([records])).toEqual([
      'dns.records.add: input "Type" becomes --type, which is already input "type". Rename it in its product overlay: flags: { "dns.records.add": { Type: "..." } }',
    ]);
  });

  test("an input named like one of the CLI's own flags fails", () => {
    expect(checkFlagClashes([command("x.list", { params: [param("dryRun", { in: "query" })] })])).toEqual([
      'x.list: input "dryRun" becomes --dry-run, which is already the CLI\'s own --dry-run. Rename it in its product overlay: flags: { "x.list": { dryRun: "..." } }',
    ]);
    expect(checkFlagClashes([command("x.add", { method: "POST", body: body([field("Body")]) })])[0]).toContain(
      "which is already the CLI's own --body",
    );
    const upload = command("videos.upload", {
      method: "PUT",
      params: [param("file", { in: "query" })],
      body: { ...body([]), contentType: "application/octet-stream" },
    });
    expect(checkFlagClashes([upload])[0]).toContain("which is already the CLI's own --file");
  });
});

describe("sections", () => {
  test("a section with a command under it passes", () => {
    expect(checkSections({ "dns records": "DNS records" }, [["dns", "records", "add"]])).toEqual([]);
  });

  test("a section with nothing under it fails; the path itself doesn't count", () => {
    expect(
      checkSections({ "dns records": "DNS records" }, [
        ["dns", "records"],
        ["dns", "zones", "list"],
      ]),
    ).toEqual(['sections["dns records"] describes a path with no commands under it']);
  });
});

describe("choices from a listing", () => {
  const schemas = { RegionModel: { properties: { RegionCode: {}, Name: {}, Country: {} } } };
  const regions = command("regions.list", { response: { shape: "list", model: "RegionModel" } });

  test("a read whose rows have the value and title fields passes, a template too", () => {
    const choices = { from: "regions.list", value: "RegionCode", title: "{Name} ({Country})" };
    expect(checkChoicesFrom("here", choices, [regions], schemas)).toEqual([]);
  });

  test("a source that isn't a read command with a model fails", () => {
    const write = command("regions.add", { method: "POST", response: { shape: "item", model: "RegionModel" } });
    expect(
      checkChoicesFrom("here", { from: "regions.add", value: "RegionCode", title: "Name" }, [write], schemas),
    ).toEqual(['here takes choices from "regions.add", which is not a read command']);
  });

  test("a field the rows don't have fails", () => {
    expect(
      checkChoicesFrom("here", { from: "regions.list", value: "Code", title: "Name" }, [regions], schemas),
    ).toEqual(['here uses "Code", which RegionModel does not have']);
  });
});

describe("prompts", () => {
  const schemas = { ZoneModel: { properties: { Id: {}, Domain: {} } } };
  const list = command("dns.zones.list", { response: { shape: "page", model: "ZoneModel" } });
  const add = command("dns.records.add", {
    method: "PUT",
    params: [param("zoneId", { brand: "DnsZoneId" })],
    body: body([field("Name"), field("Value")]),
  });
  const choices = { from: "dns.zones.list", value: "Id", title: "Domain" };

  test("questions for a command's flags and arguments pass, choices from a listing too", () => {
    const prompts = { "dns.records.add": { ask: ["Name", { field: "zoneId", choices }] } };
    expect(checkPrompts(prompts, [list, add], schemas, [{ name: "DnsZoneId", type: "integer" }])).toEqual([]);
  });

  test("a command that isn't one fails", () => {
    expect(checkPrompts({ "dns.record.add": { ask: [] } }, [add], schemas, [])).toEqual([
      'prompts names "dns.record.add", which is not a command',
    ]);
  });

  test("a field that isn't a flag or argument fails", () => {
    expect(checkPrompts({ "dns.records.add": { ask: ["Ttl"] } }, [add], schemas, [])).toEqual([
      'prompts["dns.records.add"] asks for "Ttl", which is not a flag or argument',
    ]);
  });

  test("choices from a bad listing fail", () => {
    const bad = { field: "zoneId", choices: { ...choices, title: "Name" } };
    expect(checkPrompts({ "dns.records.add": { ask: [bad] } }, [list, add], schemas, [])).toEqual([
      'prompts["dns.records.add"].zoneId uses "Name", which ZoneModel does not have',
    ]);
  });

  test("choices for an id whose brand has a lookup fail: the lookup picks", () => {
    const brand = {
      name: "DnsZoneId",
      type: "integer" as const,
      lookup: { from: "dns.zones.list", name: "Domain", value: "Id", noun: "dns zone" },
    };
    expect(
      checkPrompts({ "dns.records.add": { ask: [{ field: "zoneId", choices }] } }, [list, add], schemas, [brand]),
    ).toEqual([
      'prompts["dns.records.add"].zoneId lists choices, but DnsZoneId has a lookup that picks one already: drop choices',
    ]);
  });
});

describe("undeclaredRequestBodies", () => {
  const commands = [command("dns.zones.import", { method: "POST" }), command("pullzones.add", { method: "POST" })];

  test("a command whose spec has no body, with a content type, passes", () => {
    expect(checkUndeclaredRequestBodies(commands, { "dns.zones.import": "text/plain" }, new Set())).toEqual([]);
  });

  test("no such command, a body the spec now declares, or no content type, fail", () => {
    expect(checkUndeclaredRequestBodies(commands, { "dns.zone.import": "text/plain" }, new Set())).toEqual([
      'undeclaredRequestBodies names "dns.zone.import", which is not a command',
    ]);
    expect(
      checkUndeclaredRequestBodies(commands, { "pullzones.add": "text/plain" }, new Set(["pullzones.add"])),
    ).toEqual(['undeclaredRequestBodies names "pullzones.add", whose spec declares its body now: remove the entry']);
    expect(checkUndeclaredRequestBodies(commands, { "dns.zones.import": "zone file" }, new Set())).toEqual([
      'undeclaredRequestBodies gives "dns.zones.import" the content type "zone file", which isn\'t one',
    ]);
  });
});

describe("overlay lists naming commands", () => {
  const commands = [
    command("pullzones.add", { method: "POST", body: body([field("Name")]) }),
    command("pullzones.list"),
  ];
  const valid = {
    undeclaredBodies: ["pullzones.add"],
    withheldBodies: ["pullzones.add"],
    agentTools: { "pullzones.list": "List" },
  };

  test("commands that exist pass", () => {
    expect(checkCommandLists(commands, valid)).toEqual([]);
  });

  test("undeclaredBodies and agentTools naming no command fail", () => {
    expect(checkCommandLists(commands, { ...valid, undeclaredBodies: ["pullzones.create"] })).toEqual([
      'undeclaredBodies names "pullzones.create", which is not a command',
    ]);
    expect(checkCommandLists(commands, { ...valid, agentTools: { "pullzone.list": "List" } })).toEqual([
      'agentTools names "pullzone.list", which is not a command',
    ]);
  });

  test("withheldBodies naming no command, or one without a body, fail", () => {
    expect(checkCommandLists(commands, { ...valid, withheldBodies: ["pullzones.create"] })).toEqual([
      'withheldBodies names "pullzones.create", which is not a command',
    ]);
    expect(checkCommandLists(commands, { ...valid, withheldBodies: ["pullzones.list"] })).toEqual([
      'withheldBodies names "pullzones.list", which takes no body',
    ]);
  });
});

describe("destructive", () => {
  const commands = [
    command("pullzones.purge", { method: "POST" }),
    command("pullzones.list"),
    command("pullzones.delete", { method: "DELETE" }),
  ];

  test("a write that isn't a delete passes", () => {
    expect(checkDestructive(commands, ["pullzones.purge"])).toEqual([]);
  });

  test("a command that isn't one fails", () => {
    expect(checkDestructive(commands, ["pullzones.purge-cache"])).toEqual([
      'destructive names "pullzones.purge-cache", which is not a command',
    ]);
  });

  test("a read fails", () => {
    expect(checkDestructive(commands, ["pullzones.list"])).toEqual([
      'destructive names "pullzones.list", which only reads',
    ]);
  });

  test("a delete fails: it's destructive already, and so is one listed twice", () => {
    expect(checkDestructive(commands, ["pullzones.delete"])).toEqual([
      'destructive names "pullzones.delete", which is a delete and destructive already',
    ]);
    expect(checkDestructive(commands, ["pullzones.purge", "pullzones.purge"])).toEqual([
      'destructive names "pullzones.purge", which is a delete and destructive already',
    ]);
  });
});

describe("changingReads", () => {
  const commands = [command("pullzones.certificates.issue-free"), command("pullzones.purge", { method: "POST" })];

  test("a GET passes", () => {
    expect(checkChangingReads(commands, ["pullzones.certificates.issue-free"])).toEqual([]);
  });

  test("a command that isn't one, a write, or one named twice fails", () => {
    expect(checkChangingReads(commands, ["pullzones.nope"])).toEqual([
      'changingReads names "pullzones.nope", which is not a command',
    ]);
    expect(checkChangingReads(commands, ["pullzones.purge"])).toEqual([
      'changingReads names "pullzones.purge", a POST, which is a write already',
    ]);
    expect(
      checkChangingReads(commands, ["pullzones.certificates.issue-free", "pullzones.certificates.issue-free"]),
    ).toEqual(['changingReads names "pullzones.certificates.issue-free" twice']);
  });
});

describe("idempotent", () => {
  const commands = [
    command("pullzones.update", { method: "POST" }),
    command("apps.update", { method: "PATCH" }),
    command("pullzones.list"),
    command("pullzones.check-availability", { method: "POST", readOnly: true }),
    command("dns.records.add", { method: "PUT" }),
  ];

  test("a POST or PATCH write passes", () => {
    expect(checkIdempotent(commands, ["pullzones.update", "apps.update"])).toEqual([]);
  });

  test("a command that isn't one fails", () => {
    expect(checkIdempotent(commands, ["pullzones.upsert"])).toEqual([
      'idempotent names "pullzones.upsert", which is not a command',
    ]);
  });

  test("a read fails, even a POST: it's retried already", () => {
    expect(checkIdempotent(commands, ["pullzones.list", "pullzones.check-availability"])).toEqual([
      'idempotent names "pullzones.list", which only reads and is retried already',
      'idempotent names "pullzones.check-availability", which only reads and is retried already',
    ]);
  });

  test("a PUT fails: its method says so already; and one listed twice fails", () => {
    expect(checkIdempotent(commands, ["dns.records.add"])).toEqual([
      'idempotent names "dns.records.add", a PUT, which is idempotent already',
    ]);
    expect(checkIdempotent(commands, ["pullzones.update", "pullzones.update"])).toEqual([
      'idempotent names "pullzones.update" twice',
    ]);
  });
});

describe("action flags", () => {
  const object = (flag: string) => ({
    path: ["pullzones", "request-coalescing"],
    actions: [{ name: "set", fields: [{ flag }] }],
  });

  test("a flag of its own passes", () => {
    expect(checkActionFlags([object("wait")])).toEqual([]);
  });

  test("one the CLI adds to every command fails", () => {
    expect(checkActionFlags([object("timeout")])).toEqual([
      "bunny pullzones request-coalescing set --timeout is the CLI's own --timeout; name the field something else in the overlay",
    ]);
  });
});

describe("MCP tool names", () => {
  test(`up to ${MAX_TOOL_NAME} characters pass`, () => {
    expect(checkToolNames(["bunny_dns_zones_list", "x".repeat(MAX_TOOL_NAME)])).toEqual([]);
  });

  test("longer fail", () => {
    const tool = `bunny_${"y".repeat(MAX_TOOL_NAME - 5)}`;
    expect(checkToolNames([tool])).toEqual([
      `${tool} is ${MAX_TOOL_NAME + 1} characters; MCP clients refuse tool names over ${MAX_TOOL_NAME}. Name it in the overlay.`,
    ]);
  });
});

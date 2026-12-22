/**
 * The generator's checks on business objects (`objects` and `settings` in
 * the overlay) over made-up commands and objects.
 */
import type { BusinessObject, Deploy, Invariant } from "@bunny.net/ir";
import { describe, expect, test } from "vitest";
import type { ResolvedObject, SettingsGroup } from "../overlay/index.ts";
import { action, body, command, field, object, objectField, param } from "./fixtures.ts";
import {
  checkChoiceHandlers,
  checkChoices,
  checkClauses,
  checkConnection,
  checkDefault,
  checkDeploys,
  checkFromLink,
  checkObject,
  checkObjectIds,
  checkObjectPaths,
  checkRecords,
  checkSession,
  checkSharedSections,
  collectInvariants,
  settingsObject,
} from "./objects.ts";

const schemas = { ZoneModel: { properties: { Id: {}, Name: {}, Region: {} } } };
const zones = command("storage.zones.list", { response: { shape: "list", model: "ZoneModel" } });
const context = { commands: [zones], schemas, invariants: new Map<string, Invariant>() };

describe("clauses and choices", () => {
  test("a clause testing a field of the action passes; another fails", () => {
    expect(checkClauses("here", [{ field: "tier", set: true }], new Set(["tier"]))).toEqual([]);
    expect(checkClauses("here", [{ field: "region", equals: "DE" }], new Set(["tier"]))).toEqual([
      'here tests "region", which is not a field of the action',
    ]);
  });

  test("a choices handler uses fields of the action", () => {
    expect(checkChoices("here", { handler: "regions", uses: ["tier"] }, new Set(["tier"]), context)).toEqual([]);
    expect(checkChoices("here", { handler: "regions", uses: ["size"] }, new Set(["tier"]), context)).toEqual([
      'here uses "size", which is not a field of the action',
    ]);
  });

  test("choices from a listing are checked against it; fixed ones need nothing", () => {
    expect(
      checkChoices("here", { from: "storage.zones.list", value: "Id", title: "Name" }, new Set(), context),
    ).toEqual([]);
    expect(
      checkChoices("here", { from: "storage.zones.list", value: "Id", title: "Label" }, new Set(), context),
    ).toEqual(['here uses "Label", which ZoneModel does not have']);
    expect(checkChoices("here", { fixed: [{ title: "A", value: "a" }] }, new Set(), context)).toEqual([]);
  });
});

describe("invariants", () => {
  const ssd: Invariant = { when: [{ field: "tier", equals: "ssd" }], message: "SSD only in DE" };
  const storage = (invariants: Record<string, Invariant>, path = "storage zones"): ResolvedObject =>
    object(path, { actions: [action("create", { fields: [objectField("tier")] })], invariants });

  test("are collected by dotted name across objects", () => {
    expect([...collectInvariants([storage({ "storage.ssd-region": ssd })]).keys()]).toEqual(["storage.ssd-region"]);
  });

  test("a name declared twice fails", () => {
    expect(() =>
      collectInvariants([storage({ "storage.ssd-region": ssd }), storage({ "storage.ssd-region": ssd }, "sites")]),
    ).toThrow('objects["sites"].invariants: "storage.ssd-region" is declared twice');
  });

  test("a name that isn't dotted fails", () => {
    expect(() => collectInvariants([storage({ ssdRegion: ssd })])).toThrow(
      'objects["storage zones"].invariants: "ssdRegion" isn\'t a dotted name like "storage.ssd-region"',
    );
  });

  test("a clause on a field no action has fails", () => {
    expect(() =>
      collectInvariants([storage({ "storage.ssd-region": { when: [{ field: "region", set: true }], message: "" } })]),
    ).toThrow(
      'objects["storage zones"].invariants.storage.ssd-region tests "region", which is not a field of the action',
    );
  });
});

describe("a field's default", () => {
  test("one of the type the field takes passes", () => {
    expect(checkDefault("f", objectField("tier", { type: "choice", values: ["hdd", "ssd"], default: "hdd" }))).toEqual(
      [],
    );
    expect(checkDefault("f", objectField("size", { type: "integer", default: 3 }))).toEqual([]);
    expect(
      checkDefault("f", objectField("name", { pattern: { regex: "[a-z]+", message: "" }, default: "abc" })),
    ).toEqual([]);
  });

  test("a list or map has none", () => {
    expect(checkDefault("f", objectField("tags", { type: "list", default: "a" }))).toEqual([
      "f: a list has no default",
    ]);
  });

  test("one of another type fails", () => {
    expect(checkDefault("f", objectField("tier", { type: "choice", values: ["hdd"], default: "ssd" }))).toEqual([
      'f: default "ssd" isn\'t a choice it takes',
    ]);
    expect(checkDefault("f", objectField("size", { type: "integer", default: 1.5 }))).toEqual([
      "f: default 1.5 isn't a integer it takes",
    ]);
  });

  test("a required field or a local path has no use for one", () => {
    expect(checkDefault("f", objectField("name", { required: true, default: "x" }))).toEqual([
      "f: a required field has no use for a default",
    ]);
    expect(checkDefault("f", objectField("dir", { local: "directory", default: "." }))).toEqual([
      "f: a local path has no default",
    ]);
  });

  test("one not matching the field's pattern fails", () => {
    expect(
      checkDefault("f", objectField("name", { pattern: { regex: "[a-z]+", message: "" }, default: "ABC" })),
    ).toEqual(['f: default "ABC" doesn\'t match its own pattern']);
  });
});

describe("an object from the overlay", () => {
  const create = action("create", { fields: [objectField("name", { required: true, positional: true })] });
  const valid = object("storage zones", {
    id: { name: "zone", schema: "PositiveId", choices: { from: "storage.zones.list", value: "Id", title: "Name" } },
    actions: [create],
  });
  const at = 'objects["storage zones"].actions.create';
  const withCreate = (rest: Parameters<typeof action>[1], extra: Partial<ResolvedObject> = {}) =>
    checkObject({ ...valid, ...extra, actions: [action("create", rest)] }, context);

  test("a valid one passes, and gets its section from deploy", () => {
    expect(checkObject(valid, context).actions).toEqual([create]);
    const deploy = { section: "storage" } as Deploy;
    expect(checkObject({ ...valid, deploy }, context).section).toBe("storage");
  });

  test("its id choices are checked", () => {
    expect(() =>
      checkObject(
        { ...valid, id: { ...valid.id, choices: { from: "storage.zones.get", value: "Id", title: "Name" } } },
        context,
      ),
    ).toThrow(
      'objects["storage zones"].id.choices takes choices from "storage.zones.get", which is not a read command',
    );
  });

  test("an action declared twice, or two fields with one key or flag, fail", () => {
    expect(() => checkObject({ ...valid, actions: [create, create] }, context)).toThrow(`${at} is declared twice`);
    expect(() => withCreate({ fields: [objectField("a"), objectField("b", { flag: "a" })] })).toThrow(
      `${at} has two fields with the same key or flag`,
    );
  });

  test("an optional positional before a required one fails", () => {
    expect(() =>
      withCreate({
        fields: [objectField("a", { positional: true }), objectField("b", { positional: true, required: true })],
      }),
    ).toThrow(`${at}: the positional field a is optional, but one after it isn't`);
  });

  test("link needs a section, and linkIn needs link", () => {
    expect(() => withCreate({ link: true })).toThrow(
      `${at} links the project, but the object has no bunny.jsonc section (deploy or section)`,
    );
    expect(() => withCreate({ linkIn: "storage" })).toThrow(
      `${at}.linkIn says where a link goes, but the action doesn't link (link: true)`,
    );
    expect(withCreate({ link: true }, { section: "storage" }).section).toBe("storage");
  });

  test("unlink takes one object of an object with a section", () => {
    const remove = (target: "one" | "none") => action("delete", { target, unlink: true });
    expect(() => checkObject({ ...valid, actions: [remove("one")] }, context)).toThrow(
      'objects["storage zones"].actions.delete unlinks what it removes, so it takes one (target "one") of an object with a bunny.jsonc section',
    );
    expect(() => checkObject({ ...valid, section: "storage", actions: [remove("none")] }, context)).toThrow(
      "unlinks what it removes",
    );
    expect(checkObject({ ...valid, section: "storage", actions: [remove("one")] }, context).section).toBe("storage");
  });

  test("an unprinted field is saved to .env and secret, or it would go nowhere (or to an agent)", () => {
    const message = `${at}.unprinted: "token" is printed nowhere, so it must be saved (env) and secret (secrets)`;
    expect(() => withCreate({ unprinted: ["token"], secrets: ["token"] })).toThrow(message);
    expect(() => withCreate({ unprinted: ["token"], env: { TOKEN: "token" } })).toThrow(message);
    expect(withCreate({ unprinted: ["token"], env: { TOKEN: "token" }, secrets: ["token"] }).actions).toHaveLength(1);
  });

  test("writes is a dotted path in the document", () => {
    expect(() => withCreate({ writes: "../files" })).toThrow(
      `${at}.writes: "../files" isn't a dotted path in the document`,
    );
  });

  test("a field's type, pattern, local path, default and question are checked", () => {
    expect(() => withCreate({ fields: [objectField("tier", { type: "choice" })] })).toThrow(
      `${at}.tier is a choice without values`,
    );
    expect(() =>
      withCreate({ fields: [objectField("n", { type: "integer", pattern: { regex: "1", message: "" } })] }),
    ).toThrow(`${at}.n: a pattern or local path needs type "string"`);
    expect(() =>
      withCreate({ fields: [objectField("dir", { local: "directory", ask: { message: "Where?" } })] }),
    ).toThrow(`${at}.dir: a local path isn't asked for`);
    expect(() => withCreate({ fields: [objectField("tags", { type: "list", default: "a" })] })).toThrow(
      `${at}.tags: a list has no default`,
    );
    expect(() =>
      withCreate({
        fields: [objectField("tier", { ask: { message: "Tier?", when: [{ field: "region", set: true }] } })],
      }),
    ).toThrow(`${at}.tier.ask.when tests "region", which is not a field of the action`);
    expect(() =>
      withCreate({
        fields: [objectField("tier", { ask: { message: "Tier?", choices: { handler: "tiers", uses: ["region"] } } })],
      }),
    ).toThrow(`${at}.tier.ask.choices uses "region", which is not a field of the action`);
  });

  test("its needs are checked (needs.test.ts has the rules)", () => {
    expect(() => withCreate({ needs: ["git", "git"] })).toThrow(`${at}.needs names a capability twice`);
  });

  test("rules: an invariant by name must exist, and a spelled-out one can't also name one", () => {
    const invariant: Invariant = { when: [{ field: "name", set: false }], message: "Name it" };
    const invariants = new Map([["storage.named", invariant]]);
    const rules = (list: ResolvedObject["actions"][number]["rules"]) =>
      checkObject({ ...valid, actions: [{ ...create, rules: list }] }, { ...context, invariants });
    expect(rules([{ invariant: "storage.named" }]).actions[0]?.rules).toEqual([
      { ...invariant, invariant: "storage.named" },
    ]);
    expect(() => rules([{ invariant: "storage.gone" }])).toThrow(
      `${at}.rules[0] checks the invariant "storage.gone", which no object declares`,
    );
    expect(() => rules([{ when: [], message: "", invariant: "storage.named" }])).toThrow(
      `${at}.rules[0]: name an invariant or spell a rule out, not both`,
    );
    expect(() => rules([{ when: [{ field: "size", set: true }], message: "" }])).toThrow(
      `${at}.rules[0] tests "size", which is not a field of the action`,
    );
  });

  test("rules with a handler go after the spelled-out ones", () => {
    const spelled = { when: [{ field: "name", set: false }], message: "Name it" };
    const ok = checkObject({ ...valid, actions: [{ ...create, rules: [spelled, { handler: "h" }] }] }, context);
    expect(ok.actions[0]?.rules).toHaveLength(2);
    expect(() =>
      checkObject({ ...valid, actions: [{ ...create, rules: [{ handler: "h" }, spelled] }] }, context),
    ).toThrow(`${at}.rules: put rules with a handler after the ones spelled out`);
  });

  test("section: not beside deploy, and a plain name", () => {
    const where = 'objects["storage zones"]';
    expect(() =>
      checkObject({ ...valid, section: "storage", deploy: { section: "storage" } as Deploy }, context),
    ).toThrow(`${where}: an object bunny deploy manages links through its deploy section; drop "section"`);
    expect(() => checkObject({ ...valid, section: "Storage Zones" }, context)).toThrow(
      `${where}: section "Storage Zones" isn't a plain name`,
    );
  });

  test("replaces names a command at the action's path", () => {
    const where = 'objects["storage zones"]';
    const commands = [zones, command("storage.zones.add", { method: "POST" })];
    const replaces = (entries: Record<string, string>) =>
      checkObject({ ...valid, replaces: entries }, { ...context, commands });
    expect(() => replaces({ create: "storage.zones.create" })).toThrow(
      `${where}.replaces.create names "storage.zones.create", which is not a command`,
    );
    expect(() => replaces({ add: "storage.zones.add" })).toThrow(
      `${where}.replaces names "add", which is not one of its actions`,
    );
    expect(() => replaces({ create: "storage.zones.add" })).toThrow(
      `${where}.replaces.create: "storage.zones.add" isn't at storage zones create`,
    );
    const moved = [zones, command("storage.zones.create", { method: "POST" })];
    expect(() =>
      checkObject({ ...valid, replaces: { create: "storage.zones.create" } }, { ...context, commands: moved }),
    ).not.toThrow();
  });
});

describe("a field naming a saved connection", () => {
  const token = objectField("token", { secret: true, env: ["TOKEN"] });
  const connect = action("connect", { fields: [token], needs: ["vault"] });
  const field = objectField("connection", { connection: { savedBy: "connect" } });

  test("a string, on an action reading the vault, saved by one of the object's actions with credentials", () => {
    expect(checkConnection("f", field, { needs: ["web", "vault"] }, { actions: [connect] })).toEqual([]);
    expect(
      checkConnection("f", { ...field, type: "integer", secret: true }, { needs: ["web"] }, { actions: [] }),
    ).toEqual([
      "f: a connection is named by a string (source:name)",
      "f: a connection's name isn't a secret; its values are",
      'f: an action naming a connection needs "vault"',
      'f.connection.savedBy: the object has no action "connect"',
    ]);
    expect(
      checkConnection(
        "f",
        field,
        { needs: ["vault"] },
        { actions: [{ ...connect, needs: [], fields: [objectField("name")] }] },
      ),
    ).toEqual([
      'f.connection.savedBy: "connect" doesn\'t need "vault"',
      'f.connection.savedBy: "connect" has no credential fields (env or secret)',
    ]);
  });
});

describe("a field filled from the link, and a session", () => {
  const section = { section: "databases" };
  const deploy = { deploy: { section: "databases", fields: [{ key: "regions.primary" }] } as unknown as Deploy };

  test("fromLink is an optional (or positional) string's, boolean's or integer's, under a key of its own in the object's section", () => {
    const dir = objectField("dir", { fromLink: "migrations" });
    expect(checkFromLink("f", dir, section)).toEqual([]);
    expect(checkFromLink("f", dir, deploy)).toEqual([]);
    expect(checkFromLink("f", dir, {})).toEqual([
      "f.fromLink: the object has no bunny.jsonc section to link through (deploy or section)",
    ]);
    expect(checkFromLink("f", { ...dir, required: true }, section)).toEqual([
      "f.fromLink is for a string, boolean or integer field, optional unless it's positional",
    ]);
    expect(checkFromLink("f", { ...dir, required: true, positional: true }, section)).toEqual([]);
    expect(checkFromLink("f", { ...dir, type: "boolean" }, section)).toEqual([]);
    expect(checkFromLink("f", { ...dir, type: "list" }, section)).toEqual([
      "f.fromLink is for a string, boolean or integer field, optional unless it's positional",
    ]);
    expect(checkFromLink("f", { ...dir, fromLink: "my-dir" }, section)).toEqual([
      'f.fromLink: "my-dir" isn\'t a plain key',
    ]);
    expect(checkFromLink("f", { ...dir, fromLink: "name" }, section)).toEqual([
      'f.fromLink: "name" is already a key of the section',
    ]);
    expect(checkFromLink("f", { ...dir, fromLink: "regions" }, deploy)).toEqual([
      'f.fromLink: "regions" is already a key of the section',
    ]);
  });

  test("a session asks for an optional string flag of the action", () => {
    const session = { field: "sql", prompt: "sql> " };
    expect(checkSession("s", session, [objectField("sql")])).toEqual([]);
    expect(checkSession("s", session, [])).toEqual(['s.field: "sql" is not a field of the action']);
    expect(checkSession("s", session, [objectField("sql", { positional: true })])).toEqual([
      's.field: "sql" must be an optional string flag',
    ]);
    expect(checkSession("s", { ...session, prompt: " " }, [objectField("sql")])).toEqual(["s.prompt is empty"]);
    const own = { ...session, commands: ".", timing: ".time", set: [{ command: ".time", field: "sql" }] };
    expect(checkSession("s", own, [objectField("sql")])).toEqual([
      's: ".time" is given twice',
      's.set: "sql" is not another field of the action',
    ]);
  });
});

describe("objects together", () => {
  test("two at one path fail", () => {
    expect(checkObjectPaths([object("storage zones"), object("sites")])).toEqual([]);
    expect(checkObjectPaths([object("storage zones"), object("storage zones")])).toEqual([
      'objects: two business objects at "storage zones"',
    ]);
  });

  test("objects sharing a section share an id Schema, and at most one deploys it", () => {
    const zone = object("storage zones", { section: "storage", id: { name: "zone", schema: "StorageZoneId" } });
    const files = object("storage files", { section: "storage", id: { name: "zone", schema: "StorageZoneId" } });
    expect(checkSharedSections([zone, files])).toEqual([]);
    expect(checkSharedSections([zone, { ...files, id: { name: "zone", schema: "PositiveId" } }])).toEqual([
      'objects: "storage files" and "storage zones" both use section "storage", but their ids differ (PositiveId, StorageZoneId)',
    ]);
    const deploys = { section: "storage" } as Deploy;
    expect(
      checkSharedSections([
        { ...zone, deploy: deploys },
        { ...files, deploy: deploys },
      ]),
    ).toEqual(['objects: "storage files" and "storage zones" both deploy "storage"']);
  });

  test("each object's id Schema is an id brand or PositiveId/TextId", () => {
    const brands = [{ name: "StorageZoneId" }];
    expect(checkObjectIds([object("a"), object("b", { id: { name: "b", schema: "StorageZoneId" } })], brands)).toEqual(
      [],
    );
    expect(checkObjectIds([object("c", { id: { name: "c", schema: "ZoneId" } })], brands)).toEqual([
      'objects["c"].id.schema "ZoneId" isn\'t an id brand from the IR or PositiveId/TextId',
    ]);
  });

  test("a choices handler gets the same fields from everything naming it", () => {
    const tier = objectField("tier", { type: "choice", values: ["hdd", "ssd"] });
    const region = objectField("region", {
      ask: { message: "Region?", choices: { handler: "regions", uses: ["tier"] } },
    });
    const one = object("storage zones", { actions: [action("create", { fields: [tier, region] })] });
    const two = object("sites", {
      actions: [action("create", { fields: [{ ...tier, description: "Another description" }, region] })],
    });
    expect(checkChoiceHandlers([one, two])).toEqual([]);
    const other = object("sites", {
      actions: [action("create", { fields: [{ ...tier, values: ["ssd"] }, region] })],
    });
    expect(checkChoiceHandlers([one, other])).toEqual([
      'objects["sites"].actions.create.region uses the choices handler "regions" with other fields than objects["storage zones"].actions.create.region',
    ]);
    const id = object("databases", { id: { name: "db", schema: "TextId", choices: { handler: "regions" } } });
    expect(checkChoiceHandlers([one, id])[0]).toContain('objects["databases"].id uses the choices handler "regions"');
  });
});

describe("deploy blocks", () => {
  const document = "ScriptDocument";
  const name = objectField("name", { required: true });
  const envVars = objectField("env", { type: "map" });
  const routes = objectField("routes", { type: "list" });
  const deploy: Deploy = {
    section: "scripts",
    order: 1,
    read: "scripts.read",
    document,
    create: "create",
    update: "update",
    name: "name",
    fields: [
      { key: "env", input: "env", at: "env", entries: { key: "name" } },
      { key: "routes", input: "routes", at: "routes", merge: "grow", late: true },
    ],
    outputs: { id: "Id", name: "Name" },
  };
  const scripts = (
    rest: Partial<Deploy> = {},
    actions = [
      action("create", { fields: [name, envVars, routes], output: document }),
      action("update", { target: "one", fields: [envVars, routes], output: document }),
      action("list", { readOnly: true, output: document }),
    ],
  ): BusinessObject => object("scripts", { actions, deploy: { ...deploy, ...rest } });
  const where = 'objects["scripts"].deploy';

  test("a valid one passes, linking to another's output", () => {
    const linked = { key: "storage", input: "name", at: "storage", link: { section: "storage", output: "id" } };
    const storage = object("storage zones", {
      actions: [action("create", { fields: [name], output: "ZoneDocument" })],
      deploy: { ...deploy, section: "storage", order: 0, document: "ZoneDocument", update: undefined, fields: [] },
    });
    expect(checkDeploys([scripts(), storage])).toEqual([]);
    expect(checkDeploys([scripts({ fields: [...deploy.fields, linked] }), storage])).toEqual([]);
  });

  test("sections and orders are unique, and a section is a plain name", () => {
    const other = { ...scripts(), path: ["other"] };
    expect(checkDeploys([scripts(), { ...other, deploy: { ...deploy, order: 2 } }])[0]).toBe(
      `${where}: section "scripts" is declared twice`,
    );
    expect(checkDeploys([scripts(), { ...other, deploy: { ...deploy, section: "other" } }])[0]).toBe(
      `${where}: order 1 is taken twice`,
    );
    expect(checkDeploys([scripts({ section: "Scripts" })])).toEqual([`${where}: section "Scripts" isn't a plain name`]);
  });

  test("create and update are its own writes returning the document, with and without an id", () => {
    expect(checkDeploys([scripts({ create: "add" })])).toEqual([
      `${where}.create names "add", which is not one of its actions`,
    ]);
    expect(checkDeploys([scripts({ create: "update" })])).toEqual([`${where}.create: "update" must take no id`]);
    expect(checkDeploys([scripts({ update: "create" })])).toEqual([`${where}.update: "create" must take an id`]);
    expect(checkDeploys([scripts({ create: "list" })])).toEqual([`${where}.create: "list" only reads`]);
    expect(checkDeploys([scripts({ document: "Other" })])).toEqual([
      `${where}.create: "create" returns ScriptDocument, not the document Other`,
    ]);
  });

  test("name is a string field of create; outputs have id and name; generated isn't an output", () => {
    expect(checkDeploys([scripts({ name: "env" })])).toEqual([`${where}.name: "env" isn't a string field of create`]);
    expect(checkDeploys([scripts({ outputs: { id: "Id" } })])).toEqual([`${where}.outputs has no "name"`]);
    expect(checkDeploys([scripts({ generated: { id: "scripts.id" } })])).toEqual([
      `${where}.generated.id is also an output`,
    ]);
  });

  test("each field is declared once, isn't id or name, and feeds a field of create or update", () => {
    const env = deploy.fields[0] as Deploy["fields"][number];
    expect(checkDeploys([scripts({ fields: [env, env] })])).toEqual([`${where}.fields.env is declared twice`]);
    expect(checkDeploys([scripts({ fields: [{ ...env, key: "name.first" }] })])).toEqual([
      `${where}.fields.name.first: id and name are bunny.jsonc's own`,
    ]);
    expect(checkDeploys([scripts({ fields: [{ ...env, input: "vars" }] })])).toEqual([
      `${where}.fields.env: "vars" is not a field of create or update`,
    ]);
  });

  test("a field typed differently in create and update fails", () => {
    const actions = [
      action("create", { fields: [name, envVars, routes], output: document }),
      action("update", { target: "one", fields: [{ ...envVars, type: "list" }], output: document }),
    ];
    expect(checkDeploys([scripts({}, actions)])[0]).toBe(
      `${where}.fields.env: "env" is typed differently in create and update`,
    );
  });

  test("merge is for lists, entries and secret for maps, late for lists and maps sent with update", () => {
    const env = deploy.fields[0] as Deploy["fields"][number];
    const route = deploy.fields[1] as Deploy["fields"][number];
    expect(checkDeploys([scripts({ fields: [{ ...env, merge: "grow" }] })])).toEqual([
      `${where}.fields.env: merge is for lists`,
    ]);
    expect(checkDeploys([scripts({ fields: [{ ...route, secret: true }] })])).toEqual([
      `${where}.fields.routes: entries and secret are for maps`,
    ]);
    expect(
      checkDeploys([scripts({ fields: [{ ...env, key: "title", input: "name", entries: undefined, late: true }] })]),
    ).toEqual([`${where}.fields.title: only lists, maps and records can be late`]);
    const createOnly = [
      action("create", { fields: [name, envVars, routes], output: document }),
      action("update", { target: "one", fields: [envVars], output: document }),
    ];
    expect(checkDeploys([scripts({}, createOnly)])).toEqual([
      `${where}.fields.routes: a late field is sent with update, which doesn't take "routes"`,
    ]);
  });

  test("oneOf groups dotted keys under it", () => {
    const env = deploy.fields[0] as Deploy["fields"][number];
    expect(checkDeploys([scripts({ fields: [{ ...env, key: "source.env", oneOf: "source" }] })])).toEqual([]);
    expect(checkDeploys([scripts({ fields: [{ ...env, oneOf: "source" }] })])).toEqual([
      `${where}.fields.env: oneOf "source" only groups dotted keys under it (source.<option>)`,
    ]);
  });

  test("a link names a section some object deploys, and one of its outputs", () => {
    const linked = (link: { section: string; output: string }) =>
      scripts({ fields: [{ key: "storage", input: "name", at: "storage", link }] });
    expect(checkDeploys([linked({ section: "storage", output: "id" })])).toEqual([
      `${where}.fields.storage links to section "storage", which no object deploys`,
    ]);
    expect(checkDeploys([linked({ section: "scripts", output: "url" })])).toEqual([
      `${where}.fields.storage links to scripts's "url", which isn't one of its outputs`,
    ]);
  });
});

describe("settings groups", () => {
  const zoneSchemas = {
    PullZoneModel: { properties: { Id: {}, Name: {}, EnableLogging: {}, CacheTime: {}, OriginId: {} } },
    OriginModel: { properties: { Shielded: {} } },
  };
  const update = command("pullzones.update", {
    method: "POST",
    params: [param("id", { type: "integer", brand: "PullZoneId" })],
    body: body([
      field("EnableLogging", { type: "boolean" }),
      field("CacheTime", { type: "integer" }),
      field("LogFormat", { type: "integer", enum: [0, 1], enumNames: ["Plain", "Json"] }),
    ]),
  });
  const read = command("pullzones.get", { response: { shape: "item", model: "PullZoneModel" } });
  const list = command("pullzones.list", { response: { shape: "page", model: "PullZoneModel" } });
  const origin = command("origins.get", { response: { shape: "item", model: "OriginModel" } });
  const settingsContext = { commands: [update, read, list, origin], schemas: zoneSchemas, objects: [] };
  const group: SettingsGroup = {
    update: "pullzones.update",
    read: "pullzones.get",
    noun: "logging",
    options: { logging: { field: "EnableLogging", description: "Logging" } },
    values: { "cache-time": { field: "CacheTime", description: "Cache time" } },
  };
  const build = (rest: Partial<SettingsGroup>) =>
    settingsObject(["pullzones logging", { ...group, ...rest }], settingsContext);
  const where = 'settings["pullzones logging"]';

  test("a valid group becomes an object picking a pull zone from the list", () => {
    const built = build({});
    expect(built.actions.map((each) => each.name)).toEqual(["status", "enable", "disable", "set"]);
    expect(built.id).toEqual({
      name: "pullzone",
      schema: "PullZoneId",
      choices: { from: "pullzones.list", value: "Id", title: "Name" },
    });
  });

  test("update needs a body and read a response model", () => {
    expect(() => build({ update: "pullzones.get" })).toThrow(
      `${where}.update "pullzones.get" is not a command with a body`,
    );
    expect(() => build({ read: "pullzones.update" })).toThrow(
      `${where}.read "pullzones.update" is not a command with a response model`,
    );
  });

  test("it has options or values, and no name is both", () => {
    expect(() => build({ options: undefined, values: undefined })).toThrow(`${where} has no options or values`);
    expect(() => build({ values: { logging: { field: "CacheTime", description: "" } } })).toThrow(
      `${where}: "logging" is both an option and a value`,
    );
  });

  test("an option is a boolean in update's body", () => {
    expect(() => build({ options: { cache: { field: "CacheTime", description: "" } } })).toThrow(
      `${where}.options.cache: "CacheTime" is not a boolean in pullzones.update's body`,
    );
  });

  test("an option's state is a field read returns, or one a linked command returns", () => {
    expect(() =>
      build({ options: { logging: { field: "EnableLogging", description: "", state: "Logging" } } }),
    ).toThrow(`${where}.options.logging: PullZoneModel has no "Logging"; set state`);
    const linked = (state: { via: string; command: string; field: string }) =>
      build({ options: { logging: { field: "EnableLogging", description: "", state } } });
    expect(() => linked({ via: "OriginId", command: "origins.get", field: "Shielded" })).not.toThrow();
    expect(() => linked({ via: "Origin", command: "origins.get", field: "Shielded" })).toThrow(
      `${where}.options.logging: PullZoneModel has no "Origin"`,
    );
    expect(() => linked({ via: "OriginId", command: "origins.get", field: "Enabled" })).toThrow(
      `${where}.options.logging: origins.get doesn't return "Enabled"`,
    );
  });

  test("a value is a number, string, enum or list update's body takes, not a boolean", () => {
    expect(
      build({ values: { format: { field: "LogFormat", description: "", state: "Name" } } }).actions[3]?.fields[0],
    ).toMatchObject({
      type: "choice",
      values: ["Plain", "Json"],
    });
    expect(() => build({ values: { origin: { field: "OriginUrl", description: "" } } })).toThrow(
      `${where}.values.origin: "OriginUrl" isn't a value pullzones.update's body takes (a number, string, enum or list)`,
    );
    expect(() =>
      build({ options: undefined, values: { logging: { field: "EnableLogging", description: "" } } }),
    ).toThrow(`${where}.values.logging: "EnableLogging" is a boolean, so it's an option`);
  });

  test("defaults name options, and fixed actions send fields update's body has", () => {
    expect(() => build({ defaults: ["cache-time"] })).toThrow(
      `${where}.defaults names "cache-time", which is not an option`,
    );
    expect(() => build({ actions: { reset: { summary: "Reset", body: { CacheTime: 0 } } } })).not.toThrow();
    expect(() => build({ actions: { reset: { summary: "Reset", body: { LogLevel: 0 } } } })).toThrow(
      `${where}.actions.reset sends "LogLevel", which pullzones.update's body doesn't have`,
    );
  });
});

describe("records fields", () => {
  const records = (fields: ReadonlyArray<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    ({ type: "records", fields, ...extra }) as Parameters<typeof checkRecords>[1];
  const image = { key: "image", type: "string", description: "x", toAdd: true };

  test("a records field lists its keys, and takes no flag", () => {
    expect(checkRecords("f", records([image]))).toEqual([]);
    expect(checkRecords("f", records([]))).toEqual(["f: a records field lists its entries' keys (fields)"]);
    expect(checkRecords("f", records([image], { positional: true }))[0]).toMatch(/can't be positional/);
    expect(checkRecords("f", { type: "string", fields: [image] } as Parameters<typeof checkRecords>[1])).toEqual([
      "f.fields: only a records field has fields",
    ]);
  });

  test("keys are unique, a pattern is for strings, and a local key is never toAdd or once", () => {
    expect(checkRecords("f", records([image, image]))).toEqual(["f.fields.image is declared twice"]);
    expect(
      checkRecords(
        "f",
        records([{ key: "port", type: "integer", description: "x", pattern: { regex: "1", message: "m" } }]),
      ),
    ).toEqual(['f.fields.port: a pattern needs type "string"']);
    expect(
      checkRecords("f", records([{ key: "dockerfile", type: "string", description: "x", local: true, once: true }])),
    ).toEqual(["f.fields.dockerfile: a local key isn't sent, so it can't be toAdd or once"]);
  });
});

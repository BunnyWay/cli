/**
 * The IR's business objects and the code they name stay in step: every
 * name resolves (loading would fail otherwise), nothing is registered that
 * no object uses, and a rule the IR states is checked from that one entry,
 * by the action's input and by the model alike.
 */
import { ir } from "@bunny.net/ir/data";
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import {
  Apps,
  businessObjects,
  Databases,
  Dns,
  deployObjects,
  handlers,
  holds,
  Inputs,
  Sandboxes,
  Storage,
  StreamImports,
  StreamLibraries,
} from "./index.ts";

const named = {
  outputs: ir.objects.flatMap((object) => [
    ...object.actions.map((action) => action.output),
    ...(object.deploy ? [object.deploy.document] : []),
  ]),
  actions: ir.objects.flatMap((object) => object.actions.map((action) => action.handler)),
  choices: ir.objects.flatMap((object) =>
    [
      object.id.choices,
      ...object.actions.flatMap((action) => action.fields.map((field) => field.ask?.choices)),
    ].flatMap((choices) => (choices && "handler" in choices ? [choices.handler] : [])),
  ),
  rules: ir.objects.flatMap((object) =>
    object.actions.flatMap((action) => action.rules.flatMap((rule) => ("handler" in rule ? [rule.handler] : []))),
  ),
  reads: ir.objects.flatMap((object) => (object.deploy ? [object.deploy.read] : [])),
  generated: ir.objects.flatMap((object) => Object.values(object.deploy?.generated ?? {})),
};

type JsonSchema = {
  readonly $ref?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly anyOf?: ReadonlyArray<JsonSchema>;
};

/** Whether a dotted path (`connection.hostname`) names a property of a document's JSON Schema. */
const hasPath = (schema: Schema.Top, path: string) => {
  const document = Schema.toJsonSchemaDocument(schema);
  const definitions = document.definitions as Readonly<Record<string, JsonSchema>>;
  const resolve = (node: JsonSchema): ReadonlyArray<JsonSchema> => {
    if (node.$ref) return resolve(definitions[node.$ref.split("/").at(-1) ?? ""] ?? {});
    return node.anyOf ? node.anyOf.flatMap(resolve) : [node];
  };
  let nodes = resolve(document.schema as JsonSchema);
  for (const part of path.split(".")) {
    nodes = nodes.flatMap((node) => (node.properties?.[part] ? resolve(node.properties[part]) : []));
  }
  return nodes.length > 0;
};

describe("business objects from the IR", () => {
  test("every object in the IR is mounted", () => {
    expect(businessObjects.map((object) => object.path.join(" "))).toEqual(
      ir.objects.map((object) => object.path.join(" ")),
    );
  });

  // The overlay's content (generator/overlay/content) reaches its handlers as `args`, unchecked by any
  // compiler: here each table decodes with its handler's Schema, and a key the Schema doesn't know fails.
  test("every action's args decode with its handler's Schema, with no key left over", () => {
    const argsSchemas: Readonly<Record<string, Schema.Top>> = {
      "apps.init": Apps.DockerfileArgs,
      "databases.quickstart": Databases.QuickstartArgs,
      "dns.records.preset": Dns.PresetArgs,
      "dns.records.presets": Dns.PresetArgs,
      "storage.connection": Storage.ConnectionArgs,
      "stream.import.sources": StreamImports.SourcesArgs,
      "stream.libraries.replication.add": StreamLibraries.ReplicationArgs,
      "stream.libraries.replication.list": StreamLibraries.ReplicationArgs,
    };
    const schemaOf = (handler: string) =>
      argsSchemas[handler] ??
      (handler.startsWith("sandbox.") ? Sandboxes.SandboxArgs : undefined) ??
      (handler.startsWith("stream.import.") ? StreamImports.SourceArgs : undefined);
    for (const object of ir.objects.filter((each) => !each.settings)) {
      for (const action of object.actions.filter((each) => each.args !== undefined)) {
        const schema = schemaOf(action.handler);
        expect(schema, `${action.handler} takes args, but has no Schema here`).toBeDefined();
        const decode = Schema.decodeUnknownSync(schema as Schema.Decoder<unknown>);
        expect(() => decode(action.args, { onExcessProperty: "error" }), action.handler).not.toThrow();
      }
    }
  });

  test("every registered handler is used by some object", () => {
    for (const kind of Object.keys(named) as Array<keyof typeof named>) {
      const unused = Object.keys(handlers[kind]).filter((name) => !named[kind].includes(name));
      expect(unused, kind).toEqual([]);
    }
  });

  test("every path a deploy block reads is in its document", () => {
    expect(deployObjects.size).toBeGreaterThan(0);
    for (const [section, object] of deployObjects) {
      const paths = [...object.deploy.fields.map((field) => field.at), ...Object.values(object.deploy.outputs)];
      const missing = paths.filter((path) => !hasPath(object.document, path));
      expect(missing, `${section}: ${object.deploy.document}`).toEqual([]);
    }
    // The check itself finds a path that isn't there.
    const storage = deployObjects.get("storage");
    expect(storage && hasPath(storage.document, "connection.hostname")).toBe(true);
    expect(storage && hasPath(storage.document, "connection.colour")).toBe(false);
  });

  test("the SSD rule is one IR entry: the model's invariant and both creates' input rules", () => {
    const declared = ir.objects.find((object) => object.path.join(" ") === "storage zones")?.invariants?.[
      "storage.ssd-region"
    ];
    expect(declared).toBeDefined();
    // The generated Schemas carry the entry as the IR has it.
    expect(Inputs.invariants["storage.ssd-region"]).toEqual(declared);
    // Every action that checks it names it, with the same clauses and message.
    const naming = ir.objects.flatMap((object) =>
      object.actions.flatMap((action) =>
        action.rules.flatMap((rule) =>
          "when" in rule && rule.invariant === "storage.ssd-region"
            ? [{ action: [...object.path, action.name], rule }]
            : [],
        ),
      ),
    );
    expect(naming.map(({ action }) => action.join(" "))).toEqual(["storage zones create", "sites create"]);
    for (const { rule } of naming) expect({ when: rule.when, message: rule.message }).toEqual(declared);
    // The model refuses what create refuses, with the entry's message.
    const zone = {
      id: 1,
      name: "a",
      region: "NY",
      tier: "ssd",
      replicas: [],
      pullZones: [],
      connection: { hostname: "ny.storage.bunnycdn.com", region: "ny", password: "" },
    };
    expect(() => Schema.decodeUnknownSync(Storage.StorageZone)(zone)).toThrow(declared?.message);
    expect(() =>
      Schema.decodeUnknownSync(Inputs.StorageZonesCreateInput)({ name: "a", region: "NY", tier: "ssd" }),
    ).toThrow(declared?.message);
    expect(() => Schema.decodeUnknownSync(Inputs.SitesCreateInput)({ name: "abc", region: "NY", tier: "ssd" })).toThrow(
      declared?.message,
    );
  });

  test("the model's tiers are the ones create takes", () => {
    expect(Storage.Tier).toBe(Inputs.StorageZonesCreateTier);
  });

  test("defaults come from the IR and are filled in by decoding", () => {
    expect(Schema.decodeUnknownSync(Inputs.StorageZonesCreateInput)({ name: "a", region: "NY" })).toEqual({
      name: "a",
      region: "NY",
      tier: "hdd",
    });
    expect(Schema.decodeUnknownSync(Inputs.SitesCreateInput)({ name: "abc" })).toEqual({
      name: "abc",
      tier: "hdd",
      region: "DE",
    });
  });

  test("clauses: set, equals, and notEquals (which holds when the field is absent)", () => {
    expect(holds({ field: "domain", set: true }, { domain: "a.example" })).toBe(true);
    expect(holds({ field: "domain", set: false }, {})).toBe(true);
    expect(holds({ field: "pullZone", equals: false }, {})).toBe(false);
    expect(holds({ field: "region", notEquals: "DE" }, {})).toBe(true);
    expect(holds({ field: "region", notEquals: "DE" }, { region: "DE" })).toBe(false);
  });

  test("storage create's rules, run from data", () => {
    const create = businessObjects
      .find((object) => object.path.join(" ") === "storage zones")
      ?.actions.find((action) => action.name === "create");
    const problem = (input: unknown) => {
      try {
        Schema.decodeUnknownSync(create?.input as Schema.Decoder<unknown>)(input);
        return undefined;
      } catch (error) {
        return (error as Error).message.split("\n")[0];
      }
    };
    expect(problem({ name: "a", region: "NY", tier: "ssd" })).toBe("The ssd tier only exists in DE");
    expect(problem({ name: "a", region: "DE", tier: "ssd" })).toBeUndefined();
    expect(problem({ name: "a", region: "DE", domain: "cdn.example.com", pullZone: false })).toBe(
      "A custom domain needs a pull zone: drop --no-pull-zone",
    );
    expect(problem({ name: "a", region: "DE", domain: "cdn.example.com" })).toBeUndefined();
  });
});

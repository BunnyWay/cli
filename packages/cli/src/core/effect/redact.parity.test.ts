import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { redactBody } from "@bunny.net/effect-kit/api";
import { redactSecrets } from "@bunny.net/openapi-client/middleware.ts";

/**
 * Two redactions exist while two client stacks do: `redactSecrets` in the
 * old client's middleware, and the kit's `redactBody`, which cannot import
 * it. This table runs the same inputs through both.
 *
 * They must agree everywhere except where the kit is stricter on purpose.
 * Each kind of difference has a row here, and on a full pull-zone body the
 * differing paths are listed exactly: one more, or one fewer, fails.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

interface SchemaNode {
  readonly type?: string | ReadonlyArray<string>;
  readonly $ref?: string;
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly items?: SchemaNode;
  readonly allOf?: ReadonlyArray<SchemaNode>;
  readonly oneOf?: ReadonlyArray<SchemaNode>;
}

const spec: { components: { schemas: Record<string, SchemaNode> } } =
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../openapi-client/specs/core.json"),
      "utf8",
    ),
  );

/** A body with a value in every property the spec gives a schema, strings named after their property. */
const sample = (node: SchemaNode, name: string, depth = 0): Json => {
  if (depth > 4) return null;
  if (node.$ref !== undefined) {
    const target = spec.components.schemas[node.$ref.split("/").at(-1) ?? ""];
    return target === undefined ? null : sample(target, name, depth + 1);
  }
  const first = node.allOf?.[0] ?? node.oneOf?.[0];
  if (first !== undefined) return sample(first, name, depth);
  const type = Array.isArray(node.type)
    ? node.type.find((entry: string) => entry !== "null")
    : node.type;
  if (node.properties !== undefined || type === "object") {
    return Object.fromEntries(
      Object.entries(node.properties ?? {}).map(([key, child]) => [
        key,
        sample(child, key, depth + 1),
      ]),
    );
  }
  if (type === "array") {
    return node.items === undefined
      ? []
      : [sample(node.items, name, depth + 1)];
  }
  if (type === "boolean") return true;
  if (type === "integer" || type === "number") return 7;
  return `value-of-${name}`;
};

/** The paths at which two values differ. */
const differences = (left: unknown, right: unknown, path = ""): string[] => {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.flatMap((entry, index) =>
      differences(entry, right[index], `${path}[${index}]`),
    );
  }
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap(
      (key) =>
        differences(
          Reflect.get(left, key),
          Reflect.get(right, key),
          path === "" ? key : `${path}.${key}`,
        ),
    );
  }
  return Object.is(left, right) ? [] : [path];
};

const both = (input: unknown) => ({
  old: redactSecrets(input),
  kit: redactBody(input),
});

/** Where the kit redacts a pull-zone body and the old middleware does not: a hostname's certificate, printed whole by `--verbose` today. */
const STRICTER_ON_A_PULL_ZONE: ReadonlyArray<string> = [
  "Hostnames[0].Certificate",
];

describe("redaction parity", () => {
  test.each([
    [
      "a script with its deployment key",
      { Id: 7, Name: "n", DeploymentKey: "k", LinkedPullZones: [{ Id: 1 }] },
    ],
    ["a secret being set", { Name: "TOKEN", Secret: "value" }],
    [
      "a variable, whose value is not a secret by name",
      { Name: "A", DefaultValue: "plain", Required: true },
    ],
    [
      "a storage zone",
      {
        Id: 1,
        Password: "p",
        ReadOnlyPassword: "r",
        StorageHostname: "storage.bunnycdn.com",
      },
    ],
    [
      "a video library",
      { Id: 1, ApiKey: "k", ReadOnlyApiKey: "r", PullZoneId: 2 },
    ],
    [
      "headers in a body",
      {
        Headers: {
          Authorization: "Bearer x",
          "X-Auth-Token": "t",
          Cookie: "c",
          Accept: "json",
        },
      },
    ],
    [
      "credentials in a URL",
      {
        Url: "https://user:pass@origin.test/a?X-Amz-Signature=abc#f",
        Other: "see https://a.test/?token=1",
      },
    ],
    [
      "nothing secret",
      {
        Id: 1,
        Name: "n",
        Tags: ["a", "b"],
        Nested: { Count: 2, Flag: false, Nothing: null },
      },
    ],
    ["scalars and nothing", ["text", 1, true, null]],
    [
      "a secret name holding no value",
      { ApiKey: null, Token: undefined, Password: "" },
    ],
  ])("%s: the two agree", (_name, input) => {
    const { old, kit } = both(input);
    expect(kit).toEqual(old);
  });

  test("a full pull-zone body: they agree but for the certificate fields, where the kit is stricter", () => {
    const zone = spec.components.schemas.PullZoneModel;
    if (zone === undefined) throw new Error("PullZoneModel is not in the spec");
    const body = sample(zone, "PullZone");
    expect(Object.keys(body as object).length).toBeGreaterThan(150);

    const { old, kit } = both(body);
    const text = JSON.stringify(kit);
    // What the old redaction lets through under --verbose: the certificate itself.
    expect(JSON.stringify(old)).toContain("value-of-Certificate");
    expect(text).not.toContain("value-of-Certificate");
    for (const secret of [
      "ZoneSecurityKey",
      "AWSSigningKey",
      "AWSSigningSecret",
      "LogForwardingToken",
      "CertificateKey",
    ]) {
      expect(JSON.stringify(old)).not.toContain(`value-of-${secret}"`);
      expect(text).not.toContain(`value-of-${secret}"`);
    }
    expect(differences(old, kit)).toEqual([...STRICTER_ON_A_PULL_ZONE]);
  });

  test.each([
    [
      "a certificate under its own name",
      { Certificate: "-----BEGIN CERTIFICATE-----\nMIIB" },
      ["Certificate"],
    ],
    [
      "a PEM block under any name",
      { Body: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----" },
      ["Body"],
    ],
    ["a key answered as a list", { DeploymentKey: ["k"] }, ["DeploymentKey"]],
    ["a key answered as an object", { ApiKey: { value: "k" } }, ["ApiKey"]],
    ["a token answered as a number", { Token: 12345 }, ["Token"]],
    [
      "a secret written as a header line inside a string",
      { Note: "Authorization: Bearer k" },
      ["Note"],
    ],
    [
      "a secret written as an assignment inside a string",
      { Log: "retry with api_key=k then stop" },
      ["Log"],
    ],
    [
      "a token in the query of a URL that is not http",
      { Url: "libsql://db.test/?authToken=12345" },
      ["Url"],
    ],
    [
      "userinfo in a URL that is not http",
      { Url: "postgres://user:12345@db.test/app" },
      ["Url"],
    ],
  ])("%s: the kit redacts and the old one does not", (_name, input, paths) => {
    const { old, kit } = both(input);
    expect(differences(old, kit)).toEqual(paths);
    expect(JSON.stringify(kit)).not.toMatch(/MIIB|"k"|12345/);
  });
});

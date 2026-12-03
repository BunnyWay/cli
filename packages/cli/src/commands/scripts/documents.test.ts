import { expect, test } from "bun:test";
import { ScriptId } from "@bunny.net/scripting";
import { Option } from "effect";
import { createdDocument } from "./documents.ts";

const created = {
  script: { id: ScriptId.make(9001), name: "my-script" },
  kind: "middleware" as const,
  hostname: Option.some("https://my-script-zone.bunny-run.test"),
  linked: true,
  customDomain: Option.none(),
  customDomainError: Option.none(),
};

test("a created script's document: its keys in the order `create` always printed them, the kind as a word, and no error key when nothing failed", () => {
  const document = createdDocument(created);
  expect<unknown>(document).toEqual({
    id: 9001,
    name: "my-script",
    type: "middleware",
    hostname: "https://my-script-zone.bunny-run.test",
    linked: true,
    customDomain: null,
  });
  expect(Object.keys(document)).toEqual([
    "id",
    "name",
    "type",
    "hostname",
    "linked",
    "customDomain",
  ]);
});

test("a script without a pull zone has a null hostname; a custom domain is two bare hosts, its CNAME target null when the zone has none", () => {
  expect(
    createdDocument({
      ...created,
      hostname: Option.none(),
      customDomain: Option.some({
        hostname: "Shop.Example.net",
        cnameTarget: Option.none(),
      }),
    }),
  ).toMatchObject({
    hostname: null,
    customDomain: { hostname: "Shop.Example.net", cnameTarget: null },
  });
  expect(
    createdDocument({
      ...created,
      customDomain: Option.some({
        hostname: "shop.example.net",
        cnameTarget: Option.some("my-script-zone.b-cdn.test"),
      }),
    }).customDomain,
  ).toEqual({
    hostname: "shop.example.net",
    cnameTarget: "my-script-zone.b-cdn.test",
  });
});

test("a custom domain that could not be added is said in customDomainError, last, and only then", () => {
  const document = createdDocument({
    ...created,
    customDomainError: Option.some("The hostname is already registered."),
  });
  expect(document).toMatchObject({
    customDomain: null,
    customDomainError: "The hostname is already registered.",
  });
  expect(Object.keys(document).at(-1)).toBe("customDomainError");
});

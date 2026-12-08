import { expect, test } from "bun:test";
import { ScriptId } from "@bunny.net/scripting";
import { Option } from "effect";
import { createdDocument, initDocument } from "./documents.ts";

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

const made = {
  directory: "my-script",
  kind: "standalone" as const,
  template: "Empty",
  githubActions: false,
  dependenciesInstalled: true,
  script: Option.none(),
};

test("a new project's document: its keys in the order `init` always printed them, the kind as a word, and no script key when none was created", () => {
  const document = initDocument(made);
  expect<unknown>(document).toEqual({
    directory: "my-script",
    type: "standalone",
    template: "Empty",
    githubActions: false,
    dependenciesInstalled: true,
  });
  expect(Object.keys(document)).toEqual([
    "directory",
    "type",
    "template",
    "githubActions",
    "dependenciesInstalled",
  ]);
});

test("a created script is reported with its id and name, and its hostname only when it has one", () => {
  const withZone = initDocument({
    ...made,
    script: Option.some({
      id: 9001,
      name: "my-script",
      hostname: Option.some("https://my-script-zone.bunny-run.test"),
    }),
  });
  expect<unknown>(withZone.script).toEqual({
    id: 9001,
    name: "my-script",
    hostname: "https://my-script-zone.bunny-run.test",
  });
  expect(Object.keys(withZone)).toEqual([
    "directory",
    "type",
    "template",
    "githubActions",
    "dependenciesInstalled",
    "script",
  ]);
  const bare = initDocument({
    ...made,
    script: Option.some({
      id: 9001,
      name: "my-script",
      hostname: Option.none(),
    }),
  });
  expect<unknown>(bare.script).toEqual({ id: 9001, name: "my-script" });
});

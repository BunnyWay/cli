/**
 * Every command the CLI mounts must at least show its help. Effect's CLI only
 * checks a command's flags when that command is parsed, so a clash (two inputs
 * that both become `--type`, or an input named like `--dry-run`) would ship
 * as a command that crashes. The generator refuses those for generated
 * commands; this test covers everything mounted, business-object actions too.
 * Help never offers a stacked negative (`--no-disable-cookies`): a boolean
 * named for the negative is turned off by its opposite (`--enable-cookies`).
 * And every id that takes a name (its brand has a lookup) says so in help.
 * No command has a flag for each field of a large body: `bodyFields` picks them.
 */
import { Catalogue, describeLookup, MAX_BODY_FIELDS, shownBodyFields } from "@bunny.net/catalogue";
import { businessObjects } from "@bunny.net/domain";
import { describe, expect, test } from "vitest";
import { runCli } from "./testing/harness.ts";

const paths = [
  ...Catalogue.commands.map((command) => command.path),
  ...businessObjects.flatMap((object) => object.actions.map((action) => [...object.path, action.name])),
  // Interface commands (account.ts): about this machine, not the API.
  ...[
    "login",
    "logout",
    "whoami",
    "config show",
    "config profile list",
    "config profile remove",
    "config set",
    "config unset",
  ].map((path) => path.split(" ")),
];
const unique = [...new Map(paths.map((path) => [path.join(" "), path])).values()];

describe("every mounted command", () => {
  test.each(unique.map((path) => [path.join(" "), path] as const))("bunny %s --help", async (_, path) => {
    const result = await runCli([...path, "--help"], { offline: true });

    expect(result.stderr).not.toMatch(/Duplicate flag|ERROR/);
    expect(result.exit).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stdout).not.toMatch(/--no-(disable|block|deny|hide|exclude)\b/);
  });
});

describe("body flags", () => {
  test("a body with more fields than the limit shows only the ones its overlay lists", () => {
    const large = Catalogue.commands.filter(
      (command) => Object.keys(command.body?.schema.properties ?? {}).length > MAX_BODY_FIELDS,
    );
    expect(large.map((command) => command.id)).toEqual(expect.arrayContaining(["pullzones.update"]));
    for (const command of large) {
      expect(command.body?.common, command.id).toBeDefined();
      expect(shownBodyFields(command.body).length, command.id).toBeLessThanOrEqual(MAX_BODY_FIELDS);
    }
  });
});

describe("every id that takes a name", () => {
  const named = Catalogue.commands.flatMap((command) =>
    command.params.flatMap((param) => {
      const said = param.in === "path" && !param.detached ? describeLookup(param.brand) : undefined;
      return said ? [[command.path.join(" "), command.path, said] as const] : [];
    }),
  );
  const objects = businessObjects.flatMap((object) => {
    const said = describeLookup(object.id.brand);
    return said
      ? object.actions
          .filter((action) => action.target === "one")
          .map((action) => [[...object.path, action.name].join(" "), [...object.path, action.name], said] as const)
      : [];
  });

  test("there are some", () => {
    expect(named.length).toBeGreaterThan(50);
    expect(objects.length).toBeGreaterThan(5);
  });

  test.each([...named, ...objects])("bunny %s --help says so", async (_, path, said) => {
    const result = await runCli([...path, "--help"], { offline: true });
    expect(result.stdout.replace(/\s+/g, " ")).toContain(said);
  });
});

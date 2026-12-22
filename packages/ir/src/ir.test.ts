/**
 * The IR is a contract: the generated document fits its Schema, a document
 * of another version is refused, and the docs generator (the IR's second
 * consumer) reads nothing else and is up to date.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { renderReference } from "../../../generator/reference.ts";
import document from "./generated/ir.json" with { type: "json" };
import { CAPABILITIES, decodeIr, IR_VERSION } from "./index.ts";

const generator = new URL("../../../generator/", import.meta.url);
const reference = new URL("../../../docs/reference/", import.meta.url);

describe("the IR", () => {
  test("the generated document decodes, at the current version", () => {
    expect(decodeIr(document).irVersion).toBe(IR_VERSION);
  });

  test("version 4 also: a field can be a number, and settings groups have values", () => {
    const limits = document.objects.find((object) => object.path.join(" ") === "pullzones limits");
    const set = limits?.actions.find((action) => action.name === "set");
    expect(set?.fields.find((field) => field.key === "rate-after")?.type).toBe("number");
    expect(limits?.settings?.values?.["rate-after"]).toMatchObject({ field: "LimitRateAfter" });
  });

  test("version 4: needs, writes, withheld bodies, negations, renamed command ids; objects link through a bunny.jsonc section; older documents are refused", () => {
    expect(IR_VERSION).toBeGreaterThanOrEqual(4);
    const ir = decodeIr(document);
    const actions = ir.objects.flatMap((object) => object.actions);
    expect(actions.some((action) => action.writes !== undefined)).toBe(true);
    expect(ir.operations.commands.some((command) => command.withheldBody === true)).toBe(true);
    expect(ir.operations.commands.some((command) => command.id === "storage.zones.reset-password")).toBe(true);
    expect(() => decodeIr({ ...document, irVersion: 3 })).toThrow();
    expect(document.objects.some((object) => "link" in object)).toBe(false);
    expect(document.objects.find((object) => object.path.join(" ") === "sites")?.section).toBe("sites");
    expect(() => decodeIr({ ...document, irVersion: 2 })).toThrow();
    expect("resources" in document).toBe(false);
    expect(document.objects.filter((object) => "deploy" in object).length).toBeGreaterThan(0);
    expect(() => decodeIr({ ...document, irVersion: 1, resources: [] })).toThrow();
  });

  test("version 8: the studio capability (a page over a database, served on this machine); version 7 is refused", () => {
    expect(IR_VERSION).toBe(8);
    expect(CAPABILITIES).toContain("studio");
    expect(() => decodeIr({ ...document, irVersion: 7 })).toThrow();
  });

  test("version 6: the remote capability (a sandbox's shell and files over SSH); version 5 is refused", () => {
    expect(CAPABILITIES).toContain("remote");
    expect(() => decodeIr({ ...document, irVersion: 5 })).toThrow();
  });

  test("version 5: records fields (an app's containers by name), the terminal capability, an action's exit code and streamed output; version 4 is refused", () => {
    expect(CAPABILITIES).toContain("terminal");
    const ir = decodeIr(document);
    const apps = ir.objects.find((object) => object.path.join(" ") === "apps");
    const update = apps?.actions.find((action) => action.name === "update");
    const containers = update?.fields.find((field) => field.key === "containers");
    expect(containers?.type).toBe("records");
    expect(containers?.fields?.map((field) => field.key)).toEqual([
      "image",
      "registry",
      "dockerfile",
      "context",
      "port",
      "command",
      "env",
    ]);
    expect(apps?.deploy?.fields.find((field) => field.key === "containers")?.records).toEqual({ key: "name" });
    const console = apps?.actions.find((action) => action.name === "console");
    expect(console).toMatchObject({ needs: ["terminal"], exitCode: "exitCode", streams: true });
    expect(() => decodeIr({ ...document, irVersion: 4 })).toThrow();
  });

  test("needs: what an action needs from the machine", () => {
    const ir = decodeIr(document);
    const needs = (path: string, action: string) =>
      ir.objects.find((object) => object.path.join(" ") === path)?.actions.find((each) => each.name === action)?.needs;
    expect(needs("sites", "deploy")).toEqual(["local-files", "process", "git", "probe", "workspace"]);
    expect(needs("sites", "create")).toBeUndefined();
    expect(needs("storage files", "download")).toEqual(["local-files"]);
    expect(needs("storage files", "list")).toBeUndefined();
    // Every action with a local field says so, so an interface checks one list.
    for (const object of ir.objects) {
      for (const action of object.actions) {
        const local = action.writes !== undefined || action.fields.some((field) => field.local !== undefined);
        expect(action.needs?.includes("local-files") ?? false, `${object.path.join(" ")} ${action.name}`).toBe(local);
      }
    }
    // Optional, so an action without it still decodes; a capability nobody knows doesn't.
    const withNeeds = (value: unknown) => ({
      ...document,
      objects: document.objects.map((object) => ({
        ...object,
        actions: object.actions.map((action) => {
          const { needs: _, ...rest } = action as Record<string, unknown>;
          return value === undefined ? rest : { ...rest, needs: value };
        }),
      })),
    });
    expect(() => decodeIr(withNeeds(undefined))).not.toThrow();
    expect(() => decodeIr(withNeeds(["teleport"]))).toThrow();
  });

  test("version 4 also has the workspace capability, which a version-3 decoder would refuse", () => {
    expect(CAPABILITIES).toContain("workspace");
    const needs = (path: string, action: string) =>
      decodeIr(document)
        .objects.find((object) => object.path.join(" ") === path)
        ?.actions.find((each) => each.name === action)?.needs;
    expect(needs("scripts env", "pull")).toEqual(["workspace"]);
    expect(needs("scripts", "init")).toEqual(["process", "git", "probe", "workspace"]);
    expect(() => decodeIr({ ...document, irVersion: 3 })).toThrow();
  });

  test("version 4 also says where a person reads about a product: its docs, its dashboard listing and page for one", () => {
    const decoded = decodeIr(document);
    expect(decoded.operations.groups.find((group) => group.name === "scripts")).toMatchObject({
      docs: "https://bunny.net/docs/scripting",
      dashboard: "/scripts",
    });
    expect(decoded.operations.ids?.find((brand) => brand.name === "ScriptId")?.dashboard).toBe("/scripts/{id}");
  });

  test("a document of another version, or missing a layer, is refused", () => {
    expect(() => decodeIr({ ...document, irVersion: IR_VERSION + 1 })).toThrow();
    const { objects: _, ...withoutObjects } = document;
    expect(() => decodeIr(withoutObjects)).toThrow();
  });

  test("the docs generator reads the IR and nothing else", () => {
    const imports = ["docs.ts", "reference.ts"].flatMap((file) =>
      [...readFileSync(new URL(file, generator), "utf8").matchAll(/(?:from|import)\s+"([^"]+)"/g)].map(
        (match) => match[1] as string,
      ),
    );
    expect(
      imports.filter(
        (from) => !from.startsWith("node:") && !from.startsWith("@bunny.net/ir") && from !== "./reference.ts",
      ),
    ).toEqual([]);
  });

  test("docs/reference is what the IR says (run pnpm generate)", () => {
    const pages = renderReference(decodeIr(document));
    const onDisk = readdirSync(reference).filter((file) => file.endsWith(".md"));
    expect(onDisk.sort()).toEqual(Object.keys(pages).sort());
    for (const [file, text] of Object.entries(pages)) {
      expect(readFileSync(new URL(file, reference), "utf8"), file).toBe(text);
    }
  });
});

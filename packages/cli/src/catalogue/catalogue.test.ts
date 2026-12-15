import { describe, expect, test } from "bun:test";
import { Effect, Either } from "effect";
import { FAMILIES, SLICES } from "@/generated/catalogue/index.ts";
import { operations } from "@/generated/catalogue/operations.ts";
import { specsFor } from "./command.ts";
import { namesIn, toName, toValue } from "./enums.ts";
import { buildInput, describeRequest } from "./operation.ts";
import { project, shape, stripEmpty } from "./shape.ts";
import type { CommandMeta } from "./types.ts";

const commandAt = async (path: string): Promise<CommandMeta> => {
  const [family = ""] = path.split(" ");
  const slice = await SLICES[family]?.();
  const meta = slice?.commands.find((entry) => entry.path.join(" ") === path);
  if (!meta) throw new Error(`no ${path}`);
  return meta;
};

describe("the generated catalogue", () => {
  test("is what the generator writes from the spec and the overlay today", () => {
    const run = Bun.spawnSync(
      ["bun", "scripts/generate-catalogue.ts", "--check"],
      {
        cwd: `${import.meta.dir}/../..`,
        stderr: "pipe",
      },
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });

  test("every command has an operation, and every family a slice", async () => {
    for (const family of FAMILIES) {
      expect(SLICES[family.name]).toBeDefined();
      for (const { leaf } of family.leaves) {
        expect(
          operations[`${family.name}.${leaf.replaceAll(" ", ".")}`],
        ).toBeDefined();
      }
    }
  });

  test("no default view shows a secret field", async () => {
    for (const family of FAMILIES) {
      const slice = await SLICES[family.name]?.();
      for (const meta of slice?.commands ?? []) {
        for (const field of meta.view ?? []) {
          expect(meta.secretFields).not.toContain(field.split(".")[0]);
        }
      }
    }
  });
});

describe("a generated command's arguments", () => {
  test("path parameters and the overlay's positionals come by position, the rest as flags", async () => {
    const purge = specsFor(await commandAt("purge url"));
    expect(Object.keys(purge.positionals)).toEqual(["param:url"]);
    expect(Object.keys(purge.flags)).toEqual([
      "param:async",
      "param:exactPath",
      "force",
      "dry-run",
    ]);
    const pricing = specsFor(await commandAt("pricing show"));
    expect(Object.keys(pricing.positionals)).toEqual([
      "param:source",
      "param:resourceId",
    ]);
    expect(pricing.positionals["param:source"]?.choices).toContain(
      "Transcribing",
    );
  });

  test("a command with an answer takes --fields and --full; only a confirmed one takes --force", async () => {
    const regions = specsFor(await commandAt("regions list"));
    expect(Object.keys(regions.flags)).toEqual(["fields", "full", "dry-run"]);
  });
});

describe("building a request", () => {
  test("an enum is sent as its value, typed in any case", async () => {
    const meta = await commandAt("pricing show");
    const input = await Effect.runPromise(
      buildInput(meta, {
        params: { source: "transcribing", resourceId: 7 },
        body: undefined,
      }),
    );
    expect(input).toEqual({ path: { source: 4100, resourceId: 7 } });
    expect(describeRequest(meta, input).url).toBe(
      "https://api.bunny.net/v1/pricing/4100/7",
    );
  });

  test("a missing required input names the argument a person types", async () => {
    const result = await Effect.runPromise(
      Effect.either(
        buildInput(await commandAt("purge url"), {
          params: {},
          body: undefined,
        }),
      ),
    );
    expect(Either.isLeft(result) && result.left.message).toBe("Missing <url>.");
  });
});

describe("shaping an answer", () => {
  const enums = { Type: { values: [0, 2], names: ["A", "CNAME"] } };

  test("names replace enum values at any depth, and unknown values stay numbers", () => {
    expect(toName(enums.Type, 2)).toBe("CNAME");
    expect(toName(enums.Type, 9)).toBe(9);
    expect(toValue(enums.Type, "c-name")).toBe(2);
    expect(namesIn([{ Type: 0 }, { Type: 9 }], enums)).toEqual([
      { Type: "A" },
      { Type: 9 },
    ]);
  });

  test("a projection keeps nesting through arrays, and empties are dropped but false and 0 stay", () => {
    expect(
      project({ Id: 1, Hostnames: [{ Value: "a", Secret: "x" }] }, [
        "Id",
        "Hostnames.Value",
      ]),
    ).toEqual({
      Id: 1,
      Hostnames: [{ Value: "a" }],
    });
    expect(stripEmpty({ A: null, B: "", C: [], D: false, E: 0 })).toEqual({
      D: false,
      E: 0,
    });
  });

  test("a secret is left out unless asked for by name", async () => {
    const meta = await commandAt("api-keys list");
    const page = {
      Items: [{ Id: 1, Key: "CANARY-key", Roles: ["Admin"] }],
      TotalItems: 1,
    };
    expect(JSON.stringify(shape(meta, page))).not.toContain("CANARY-key");
    expect(
      JSON.stringify(shape(meta, page, { fields: ["Id", "Key"] })),
    ).toContain("CANARY-key");
  });
});

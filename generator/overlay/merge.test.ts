/**
 * Merging the product overlays: two products can't claim one key, entry or
 * business object path, and `outputOrder` pins only products there are.
 * Then each object's defaults are filled in.
 */
import { describe, expect, test } from "vitest";
import { checkOutputOrder, merger, type Product, resolveObject } from "./merge.ts";
import type { ObjectOverlay } from "./types.ts";

const thing = (path: string) => ({ path: path.split(" ") }) as unknown as ObjectOverlay;
const products: ReadonlyArray<Product> = [
  ["cdn.ts", { commands: { PullZone_List: "pullzones list" }, secretFields: ["ApiKey"], objects: [thing("cdn")] }],
  [
    "stream.ts",
    { commands: { Video_List: "videos list" }, secretFields: ["ReadOnlyApiKey"], objects: [thing("stream")] },
  ],
];

describe("outputOrder", () => {
  test("pinning products there are passes", () => {
    expect(checkOutputOrder(products, { secretFields: ["stream.ts"] })).toEqual([]);
  });

  test("pinning one that isn't fails", () => {
    expect(checkOutputOrder(products, { secretFields: ["storage.ts"] })).toEqual([
      "overlay: outputOrder.secretFields names storage.ts, which is not in products",
    ]);
  });
});

describe("merging", () => {
  test("parts merge in products order, or outputOrder's", () => {
    const merge = merger(products, { secretFields: ["stream.ts"], objects: ["stream.ts"] });
    expect(merge.record("commands", (overlay) => overlay.commands)).toEqual({
      PullZone_List: "pullzones list",
      Video_List: "videos list",
    });
    expect(merge.list("secretFields", (overlay) => overlay.secretFields)).toEqual(["ReadOnlyApiKey", "ApiKey"]);
    expect(merge.objects().map((each) => each.path.join(" "))).toEqual(["stream", "cdn"]);
  });

  test("a key two products define fails, naming both files", () => {
    const clash: ReadonlyArray<Product> = [...products, ["dns.ts", { commands: { Video_List: "dns list" } }]];
    expect(() => merger(clash, {}).record("commands", (overlay) => overlay.commands)).toThrow(
      'overlay: commands "Video_List" is defined in both stream.ts and dns.ts',
    );
  });

  test("an entry two products list fails; one product listing it twice doesn't", () => {
    const twice: ReadonlyArray<Product> = [["cdn.ts", { hidden: ["A", "A"] }]];
    expect(merger(twice, {}).list("hidden", (overlay) => overlay.hidden)).toEqual(["A", "A"]);
    const clash: ReadonlyArray<Product> = [...products, ["dns.ts", { secretFields: ["ApiKey"] }]];
    expect(() => merger(clash, {}).list("secretFields", (overlay) => overlay.secretFields)).toThrow(
      'overlay: secretFields "ApiKey" is listed in both cdn.ts and dns.ts',
    );
  });

  test("two business objects at one path fail", () => {
    const clash: ReadonlyArray<Product> = [...products, ["sites.ts", { objects: [thing("cdn")] }]];
    expect(() => merger(clash, {}).objects()).toThrow('overlay: objects "cdn" is declared in both cdn.ts and sites.ts');
  });
});

describe("resolving an object", () => {
  test("a flag defaults to the key in kebab case, fields to none, in the IR's key order", () => {
    const object: ObjectOverlay = {
      path: ["videos"],
      singular: "video",
      description: "Videos",
      id: { name: "id", schema: "VideoId" },
      actions: [
        {
          name: "status",
          summary: "Show one",
          target: "one",
          readOnly: true,
          handler: "videos.status",
          output: "Video",
        },
        {
          name: "transcribe",
          summary: "Transcribe one",
          target: "one",
          readOnly: false,
          destructive: true,
          fields: [
            { key: "sourceLanguage", type: "string", description: "Spoken" },
            { key: "title", flag: "generate-title", type: "boolean", description: "A title too" },
          ],
          handler: "videos.transcribe",
          output: "Video",
        },
      ],
    };
    const [status, transcribe] = resolveObject(object).actions;
    expect(Object.keys(status ?? {})).toEqual(["name", "summary", "target", "readOnly", "fields", "handler", "output"]);
    expect(status?.fields).toEqual([]);
    expect(Object.keys(transcribe ?? {}).slice(0, 6)).toEqual([
      "name",
      "summary",
      "target",
      "readOnly",
      "destructive",
      "fields",
    ]);
    expect(transcribe?.fields.map((field) => [field.key, field.flag])).toEqual([
      ["sourceLanguage", "source-language"],
      ["title", "generate-title"],
    ]);
    expect(Object.keys(transcribe?.fields[0] ?? {})).toEqual(["key", "flag", "type", "description"]);
  });
});

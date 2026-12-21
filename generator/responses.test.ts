/**
 * How a command's answer is shaped from its spec: an item, a list, or a page,
 * and how each spec's pages are read.
 */
import { describe, expect, test } from "vitest";
import type { Operation, Schema } from "./checks/spec.ts";
import { reachesPatched, shapeOf } from "./responses.ts";
import { schemaReader } from "./schemas.ts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const list = (item: string) => ({ type: "array", items: ref(item) });
const operation = (...query: Array<string>): Operation => ({
  operationId: "List",
  parameters: query.map((name) => ({ name, in: "query" })),
});

const schemas: Record<string, Schema> = {
  Zone: { type: "object", properties: { Id: { type: "integer" } } },
  ZonePage: { type: "object", properties: { Items: list("Zone"), TotalItems: { type: "integer" } } },
  VideoPage: { type: "object", properties: { items: list("Zone"), totalItems: { type: "integer" } } },
  Meta: { type: "object", properties: { totalItems: { type: "integer" } } },
  AppPage: { type: "object", properties: { items: list("Zone"), cursor: { type: "string" }, meta: ref("Meta") } },
};
const reader = schemaReader(schemas);

describe("a response's shape", () => {
  test("one item, or a list, of a model", () => {
    expect(shapeOf(operation(), ref("Zone"), reader)).toEqual({ shape: "item", model: "Zone" });
    expect(shapeOf(operation(), list("Zone"), reader)).toEqual({ shape: "list", model: "Zone" });
  });

  test("the usual page says nothing about its paging", () => {
    expect(shapeOf(operation("page", "perPage"), ref("ZonePage"), reader)).toEqual({ shape: "page", model: "Zone" });
  });

  test("Stream's page names its fields", () => {
    expect(shapeOf(operation("page", "itemsPerPage"), ref("VideoPage"), reader)).toEqual({
      shape: "page",
      model: "Zone",
      paging: { items: "items", total: "totalItems", size: "itemsPerPage" },
    });
  });

  test("a page by cursor finds its total under meta", () => {
    expect(shapeOf(operation("limit", "nextCursor"), ref("AppPage"), reader)).toEqual({
      shape: "page",
      model: "Zone",
      paging: { items: "items", total: "meta.totalItems", size: "limit", cursor: "nextCursor", next: "cursor" },
    });
  });
});

test("a response reaches a patched model through its refs, however deep", () => {
  expect(reachesPatched(ref("AppPage"), schemas, new Set(["Zone"]))).toBe(true);
  expect(reachesPatched(ref("AppPage"), schemas, new Set(["Other"]))).toBe(false);
});

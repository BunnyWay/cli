import { expect, test } from "bun:test";
import { inOneOrder } from "./in-one-order.ts";

test("step events and lines merge in the order they happened", () => {
  const events = [
    { event: "started", label: "Fetching" },
    { event: "ended", label: "Fetching" },
    { event: "started", label: "Writing" },
  ];
  expect(
    inOneOrder(events, [
      ["info: before anything", 0],
      ["success: after the fetch", 2],
      ["warn: also after it", 2],
      ["info: at the end", 3],
    ]),
  ).toEqual([
    "info: before anything",
    "started Fetching",
    "ended Fetching",
    "success: after the fetch",
    "warn: also after it",
    "started Writing",
    "info: at the end",
  ]);
  // No events: the lines alone; no lines: the events alone.
  expect(inOneOrder([], [["info: alone", 0]])).toEqual(["info: alone"]);
  expect(inOneOrder(events, [])).toEqual([
    "started Fetching",
    "ended Fetching",
    "started Writing",
  ]);
});

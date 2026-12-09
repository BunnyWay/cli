import { expect, test } from "bun:test";
import { validateMaxResults } from "./list.ts";

test("--max-results accepts a positive integer", () => {
  expect(() => validateMaxResults(undefined)).not.toThrow();
  expect(() => validateMaxResults(1)).not.toThrow();
  expect(() => validateMaxResults(500_000)).not.toThrow();
});

test("--max-results rejects values outside the 1-500,000 range", () => {
  expect(() => validateMaxResults(0)).toThrow(/between 1 and 500,000/);
  expect(() => validateMaxResults(-1)).toThrow(/between 1 and 500,000/);
  expect(() => validateMaxResults(1.5)).toThrow(/between 1 and 500,000/);
  expect(() => validateMaxResults(500_001)).toThrow(/between 1 and 500,000/);
});

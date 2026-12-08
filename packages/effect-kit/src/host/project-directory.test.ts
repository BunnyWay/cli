import { describe, expect, test } from "bun:test";
import { isPlainFileName } from "./project-directory.ts";

describe("isPlainFileName", () => {
  test.each([
    "script.json",
    ".env",
    "a",
    "name with spaces.txt",
    "..hidden",
  ])("accepts %p", (name) => {
    expect(isPlainFileName(name)).toBe(true);
  });

  test.each([
    "",
    ".",
    "..",
    "../victim",
    "nested/file",
    "nested\\file",
    "..\\victim",
    "C:victim",
    "file:stream",
    ".. ",
    "name.",
    "name ",
  ])("refuses %p", (name) => {
    expect(isPlainFileName(name)).toBe(false);
  });
});

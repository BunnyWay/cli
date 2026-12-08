import { describe, expect, test } from "bun:test";
import { Either } from "effect";
import { ownsName, ownsPath } from "./asset.ts";
import { assetPathFrom } from "./asset-path.ts";

describe("ownsName", () => {
  test.each([
    ["index.html", true],
    ["a.b", true],
    ["a.", true],
    ["well-known", true],
    [".well-known", true],
    ["_headers", true],
    ["", true],
    ["a/.env", true],
    [".env", false],
    [".git", false],
    [".bunny", false],
    [".", false],
    ["..", false],
    ["...", false],
    [".well-known ", false],
    [".well-knowN", false],
    [".Well-Known", false],
    [".well-known.bak", false],
    [".well-known/x", false],
    [".a\nb", false],
    [".a/b", false],
  ])("%p: %p", (name, owned) => {
    expect(ownsName(name)).toBe(owned);
  });
});

describe("ownsPath", () => {
  const path = (text: string) => Either.getOrThrow(assetPathFrom(text));

  test.each([
    ["index.html", true],
    ["a/b/c.txt", true],
    [".well-known/security.txt", true],
    ["a/.well-known/x", true],
    [".env", false],
    ["a/.env", false],
    [".git/config", false],
    ["a/.cache/b/c.txt", false],
    [".bunny/assets.json", false],
    [".well-known/.hidden", false],
  ])("%p: %p", (text, owned) => {
    expect(ownsPath(path(text))).toBe(owned);
  });
});

/** Help lines are one line of sentences, whatever the spec's descriptions look like. */
import { describe, expect, test } from "vitest";
import { sentences } from "./cli.ts";

describe("sentences", () => {
  test("doesn't double a full stop the spec already wrote", () => {
    expect(sentences(["The ID of the video library.", "Default: the one bunny.jsonc links"])).toBe(
      "The ID of the video library. Default: the one bunny.jsonc links",
    );
  });

  test("a description that wraps over lines is one line", () => {
    expect(sentences(["Whether to deploy.\nSet to false to keep it undeployed.", "One of: a, b"])).toBe(
      "Whether to deploy. Set to false to keep it undeployed. One of: a, b",
    );
  });

  test("leaves out empty parts and keeps the last part's own ending", () => {
    expect(sentences([undefined, "", "  Its name.  "])).toBe("Its name.");
  });
});

import { describe, expect, test } from "bun:test";
import { serialiseEnvEntries } from "./env-file.ts";

describe("serialiseEnvEntries", () => {
  test("writes one KEY=value line per entry, in order, each ended by a newline", () => {
    expect(
      serialiseEnvEntries([
        { key: "B", value: "two" },
        { key: "A", value: "" },
      ]),
    ).toBe("B=two\nA=\n");
  });

  test("writes nothing for no entries", () => {
    expect(serialiseEnvEntries([])).toBe("");
  });
});

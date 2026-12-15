import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import type { Family } from "@/root/families.ts";
import { nativeLeaf } from "@/root/native.ts";
import { group } from "@/root/tree.ts";
import { completions, formatCandidates } from "./complete.ts";

const leaf = nativeLeaf(
  {
    command: "rm <name>",
    describe: "Remove a thing.",
    aliases: ["delete"],
    positionals: {},
    flags: {
      force: flag.boolean("force", "Skip confirmation", { alias: "f" }),
    },
  },
  () => Effect.void,
);

const all: ReadonlyArray<Family> = [
  {
    command: "things",
    describe: "Manage things.",
    tree: async () => group("Manage things.", { rm: async () => leaf }),
  },
  {
    command: "secret",
    describe: "Hidden.",
    hidden: true,
    tree: async () => leaf,
  },
];

describe("completions", () => {
  test("offers the visible families first", async () => {
    expect(await completions([], all)).toEqual([["things", "Manage things."]]);
  });

  test("walks groups by name or alias and ends on a leaf's flags", async () => {
    expect(await completions(["things"], all)).toEqual([
      ["rm", "Remove a thing."],
    ]);
    const flags = (await completions(["things", "delete", "x"], all)).map(
      ([word]) => word,
    );
    expect(flags).toContain("--force");
    expect(flags).toContain("--profile");
  });

  test("offers nothing past a word it does not know", async () => {
    expect(await completions(["things", "nope"], all)).toEqual([]);
  });

  test("formats per shell", () => {
    const rows = [["a:b", "Does a"]] as const;
    expect(formatCandidates(rows, "bash")).toBe("a:b");
    expect(formatCandidates(rows, "zsh")).toBe("a\\:b:Does a");
    expect(formatCandidates(rows, "fish")).toBe("a:b\tDoes a");
  });
});

import { expect, test } from "bun:test";
import { parseArgs } from "@/core/cli-spec/parse.ts";
import {
  PLAYER_FLAGS,
  playerChangesFromFlags,
  playerFlagsFrom,
  rewriteControlsArgs,
} from "./flags.ts";

const controls = (args: string[]) => {
  const parsed = parseArgs(rewriteControlsArgs(args), {
    positionals: {},
    flags: PLAYER_FLAGS,
  });
  if (!parsed.ok) throw new Error("did not parse");
  return playerChangesFromFlags(playerFlagsFrom(parsed.values)).controls;
};

// A string flag can't say "alone" or "--no-", so the words are rewritten before parsing.
test("--controls alone restores the defaults, --no-controls turns them off", () => {
  expect(controls(["--controls"])).toEqual(expect.any(Array));
  expect(controls(["--controls", "--heatmap"])).toEqual(expect.any(Array));
  expect(controls(["--no-controls"])).toBe(false);
  expect(controls(["--controls", "play,volume"])).toEqual(["play", "volume"]);
});

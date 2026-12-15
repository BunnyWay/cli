import { expect, test } from "bun:test";
import { parseArgs } from "@/core/cli-spec/parse.ts";
import {
  PLAYER_FLAGS,
  type PlayerFlags,
  playerChangesFromFlags,
} from "./flags.ts";

const controls = (args: string[]) => {
  const parsed = parseArgs(args, {
    positionals: {},
    flags: PLAYER_FLAGS,
  });
  if (!parsed.ok) throw new Error("did not parse");
  return playerChangesFromFlags(parsed.values as PlayerFlags).controls;
};

test("--controls alone restores the defaults, --no-controls turns them off", () => {
  expect(controls(["--controls"])).toEqual(expect.any(Array));
  expect(controls(["--controls", "--heatmap"])).toEqual(expect.any(Array));
  expect(controls(["--no-controls"])).toBe(false);
  expect(controls(["--controls", "play,volume"])).toEqual(["play", "volume"]);
});

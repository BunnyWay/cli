import { expect, test } from "bun:test";
import { terminal } from "@/commands/stream/test-layer.ts";
import { CANCEL } from "@/core/effect/testing/scripted-prompt.ts";
import { nextCollectionName } from "./update.ts";

test("no --name and no way to prompt is an error", async () => {
  await expect(
    terminal().run(nextCollectionName("old", undefined, false)),
  ).rejects.toThrow("Nothing to update.");
});

test("a blank answer or a cancel leaves the name alone", async () => {
  const term = terminal({ interactive: true, answers: ["", CANCEL] });
  expect(
    await term.run(nextCollectionName("old", undefined, true)),
  ).toBeUndefined();
  expect(
    await term.run(nextCollectionName("old", undefined, true)),
  ).toBeUndefined();
});

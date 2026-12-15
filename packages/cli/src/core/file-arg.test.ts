import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchingFiles } from "./file-arg.ts";

const VIDEO = [".mp4", ".mov"];
let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bunny-file-arg-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("matchingFiles lists only files with a wanted extension, sorted, case-insensitively", async () => {
  await Bun.write(join(dir, "b.MOV"), "x");
  await Bun.write(join(dir, "a.mp4"), "x");
  await Bun.write(join(dir, "notes.txt"), "x");
  await mkdir(join(dir, "folder.mp4"));
  expect(matchingFiles(dir, VIDEO)).toEqual(["a.mp4", "b.MOV"]);
  expect(matchingFiles(join(dir, "missing"), VIDEO)).toEqual([]);
});

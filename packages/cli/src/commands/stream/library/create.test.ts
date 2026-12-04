import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import promptsLib from "prompts";
import type { ArgumentsCamelCase } from "yargs";
import { STREAM_MANIFEST } from "@/commands/stream/constants.ts";
import { logger } from "@/core/logger.ts";
import { loadManifest } from "@/core/manifest.ts";
import { streamLibraryCreateCommand } from "./create.ts";

const originalFetch = globalThis.fetch;
const originalStdinTTY = process.stdin.isTTY;
const originalStdoutTTY = process.stdout.isTTY;
let spies: ReturnType<typeof spyOn>[] = [];
let posted: Record<string, unknown>[] = [];
let dir = "";
let cwd = "";

function injectedLeft(): number {
  return (
    (promptsLib as unknown as { _injected?: unknown[] })._injected?.length ?? 0
  );
}

beforeEach(async () => {
  cwd = process.cwd();
  dir = await mkdtemp(join(tmpdir(), "bunny-stream-create-"));
  process.chdir(dir);
  // A terminal, so every prompt would be asked unless --force skips it.
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  posted = [];
  spies = (["log", "success", "dim", "warn", "info"] as const).map((method) =>
    spyOn(logger, method).mockImplementation(() => true),
  );
  globalThis.fetch = (async (input: Request | string) => {
    const request = input instanceof Request ? input : new Request(input);
    const body = (await request.json()) as Record<string, unknown>;
    posted.push(body);
    return Response.json({ Id: 7, Name: body.Name, ApiKey: "library-key" });
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  process.stdin.isTTY = originalStdinTTY;
  process.stdout.isTTY = originalStdoutTTY;
  for (const spy of spies) spy.mockRestore();
  // Drop answers a failing test left unused, so they don't leak into the next one.
  (promptsLib as unknown as { _injected?: unknown[] })._injected = undefined;
  process.chdir(cwd);
  await rm(dir, { recursive: true, force: true });
});

function create(args: Record<string, unknown>): Promise<unknown> {
  return (
    streamLibraryCreateCommand.handler as (args: unknown) => Promise<unknown>
  )({
    apiKey: "test-key",
    profile: "default",
    output: "text",
    ...args,
  } as unknown as ArgumentsCamelCase);
}

test("--force in a terminal asks nothing and creates with no replicas, link or .env", async () => {
  // Answers that would be consumed if any prompt ran: replicate? link? save .env? add videos?
  promptsLib.inject([true, true, true, "later"]);
  await create({ name: "my-library", force: true });

  expect(injectedLeft()).toBe(4);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    Name: "my-library",
    ReplicationRegions: [],
  });
  expect(loadManifest(STREAM_MANIFEST)).toEqual({});
  expect(await Bun.file(join(dir, ".env")).exists()).toBe(false);
});

test("--force still uses the flags it is given", async () => {
  await create({
    name: "my-library",
    force: true,
    replicationRegions: ["NY,LA"],
    link: true,
  });

  expect(posted[0]).toMatchObject({ ReplicationRegions: ["NY", "LA"] });
  expect(loadManifest(STREAM_MANIFEST)).toEqual({ id: 7, name: "my-library" });
});

test("--force without a name fails instead of prompting for one", async () => {
  promptsLib.inject(["typed-name"]);
  const errorSpy = spyOn(logger, "error").mockImplementation(() => true);
  const exitSpy = spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  try {
    await expect(create({ force: true })).rejects.toThrow("exit 1");
    expect(errorSpy).toHaveBeenCalledWith("A library name is required.");
  } finally {
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  }
  expect(injectedLeft()).toBe(1);
  expect(posted).toHaveLength(0);
});

test("without --force a terminal run still prompts", async () => {
  // replicate? no; link? no; save .env? no; add videos: later.
  promptsLib.inject([false, false, false, "later"]);
  await create({ name: "my-library" });

  expect(injectedLeft()).toBe(0);
  expect(posted[0]).toMatchObject({ ReplicationRegions: [] });
});

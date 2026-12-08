import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { RegionLookupError, Sandbox } from "@bunny.net/sandbox";
import promptsLib from "prompts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { pickRegion } from "./create.ts";

const auth = { apiKey: "test-key" };

// isInteractive() reads both flags; restore them even when the body throws.
async function withTTY<T>(fn: () => Promise<T>): Promise<T> {
  const stdin = process.stdin.isTTY;
  const stdout = process.stdout.isTTY;
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
  try {
    return await fn();
  } finally {
    process.stdin.isTTY = stdin;
    process.stdout.isTTY = stdout;
  }
}

describe("pickRegion", () => {
  let lookup:
    | ReturnType<typeof spyOn<typeof Sandbox, "nearestRegion">>
    | undefined;
  let warn: ReturnType<typeof spyOn<typeof logger, "warn">> | undefined;
  beforeEach(() => {
    warn = spyOn(logger, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    lookup?.mockRestore();
    warn?.mockRestore();
  });

  test("uses the nearest region when it can be determined", async () => {
    lookup = spyOn(Sandbox, "nearestRegion").mockResolvedValue("DE");
    expect(await pickRegion(auth)).toBe("DE");
  });

  test("asks for a region when the lookup fails in a terminal", async () => {
    lookup = spyOn(Sandbox, "nearestRegion").mockRejectedValue(
      new RegionLookupError("No region with capacity was found."),
    );
    promptsLib.inject([" ny "]);
    expect(await withTTY(() => pickRegion(auth))).toBe("NY");
    expect(warn).toHaveBeenCalledWith("No region with capacity was found.");
  });

  test("requires an answer to the prompt", async () => {
    lookup = spyOn(Sandbox, "nearestRegion").mockRejectedValue(
      new RegionLookupError("No region with capacity was found."),
    );
    promptsLib.inject([""]);
    await expect(withTTY(() => pickRegion(auth))).rejects.toThrow(
      "A region is required.",
    );
  });

  test("fails with a --region hint when it cannot prompt", async () => {
    lookup = spyOn(Sandbox, "nearestRegion").mockRejectedValue(
      new RegionLookupError("No region with capacity was found."),
    );
    const err = await pickRegion(auth, "json").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserError);
    expect((err as UserError).hint).toContain("--region");
  });

  test("lets other errors through", async () => {
    lookup = spyOn(Sandbox, "nearestRegion").mockRejectedValue(
      new Error("boom"),
    );
    await expect(pickRegion(auth)).rejects.toThrow("boom");
  });
});

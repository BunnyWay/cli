import { expect, test } from "bun:test";
import { Effect, Either } from "effect";
import { Prompt } from "@/core/effect/prompt.ts";
import { scriptedPrompt } from "@/core/effect/testing/scripted-prompt.ts";
import { promptSiteName, resolveSiteRegion } from "./provision.ts";

const run = (
  name: string | undefined,
  interactive: boolean,
  answers: unknown[] = [],
) =>
  Effect.runPromise(
    Effect.either(
      Effect.provideService(
        promptSiteName(name, interactive),
        Prompt,
        scriptedPrompt(answers).prompt,
      ),
    ),
  );

const message = (result: Either.Either<string, { message: string }>) =>
  Either.isLeft(result) ? result.left.message : undefined;

test("promptSiteName normalizes and validates a passed name", async () => {
  expect(await run("My-Site", false)).toEqual(Either.right("my-site"));
  expect(await run("  Blog  ", false)).toEqual(Either.right("blog"));
});

test("promptSiteName rejects a missing name when non-interactive, and an invalid one", async () => {
  expect(message(await run(undefined, false))).toContain(
    "Site name is required",
  );
  expect(message(await run("Not A Name!", false))).toContain(
    "not a valid site name",
  );
});

test("promptSiteName prompts when no name is passed and normalizes the answer", async () => {
  expect(await run(undefined, true, ["Prompted-Name"])).toEqual(
    Either.right("prompted-name"),
  );
});

test("resolveSiteRegion pins the Edge (SSD) tier to DE", () => {
  expect(resolveSiteRegion(undefined, "ssd")).toBeUndefined();
  expect(resolveSiteRegion("de", "ssd")).toBe("DE");
  expect(() => resolveSiteRegion("NY", "ssd")).toThrow(
    "only available with DE",
  );
});

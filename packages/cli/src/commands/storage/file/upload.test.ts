import { expect, test } from "bun:test";
import { Effect, Either } from "effect";
import { Prompt } from "@/core/effect/prompt.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { remotePath, uploadDestination } from "./upload.ts";

const destination = (
  to: string | undefined,
  interactive: boolean,
  answers: ReadonlyArray<ScriptedAnswer> = [],
) =>
  Effect.runPromise(
    Effect.either(
      Effect.provideService(
        uploadDestination("./photo.png", to, interactive),
        Prompt,
        scriptedPrompt(answers).prompt,
      ),
    ),
  );

test("--to wins and is used verbatim, with a trailing slash meaning 'into this directory'", () => {
  expect(remotePath("./photo.png", "images/x.png")).toBe("images/x.png");
  expect(remotePath("./photo.png", "images/")).toBe("images/photo.png");
});

test("no --to and no prompt uploads to the zone root under the file's name", () => {
  expect(remotePath("./dist/photo.png", undefined)).toBe("photo.png");
});

test("a blank answer means the zone root, an answered path is used", async () => {
  expect(await destination(undefined, true, [""])).toEqual(
    Either.right("photo.png"),
  );
  expect(await destination(undefined, true, ["images/"])).toEqual(
    Either.right("images/photo.png"),
  );
});

// Cancelling must not fall through to the blank-means-root path and overwrite a root object.
test("cancelling the prompt fails instead of uploading to the root", async () => {
  const outcome = await destination(undefined, true, [CANCEL]);
  expect(Either.isLeft(outcome)).toBe(true);
});

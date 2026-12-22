import { ApiRejected } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import { describe, expect, test } from "vitest";
import {
  decodeObject,
  Incomplete,
  InvalidObject,
  isNotFound,
  notFoundAs,
  ObjectNotFound,
  stoppedAt,
} from "./errors.ts";

const rejected = (status: number) => new ApiRejected({ operation: "apps.get", status, reason: "no" });

describe("isNotFound", () => {
  test("only the API answering 404", () => {
    expect(isNotFound(rejected(404))).toBe(true);
    expect(isNotFound(rejected(500))).toBe(false);
    expect(isNotFound({ _tag: "RegistryFailed", status: 404 })).toBe(false);
  });
});

describe("notFoundAs", () => {
  test("a 404 becomes ObjectNotFound; anything else stays as it was", async () => {
    const gone = await Effect.runPromise(Effect.flip(Effect.fail(rejected(404)).pipe(notFoundAs("App", 7))));
    expect(gone).toBeInstanceOf(ObjectNotFound);
    expect(gone.message).toBe("App 7 not found");

    const broken = await Effect.runPromise(Effect.flip(Effect.fail(rejected(500)).pipe(notFoundAs("App", 7))));
    expect(broken).toBeInstanceOf(ApiRejected);
  });
});

describe("decodeObject", () => {
  const Thing = Schema.Struct({ name: Schema.NonEmptyString });

  test("decodes, or fails with InvalidObject naming the first line of what didn't fit", async () => {
    expect(await Effect.runPromise(decodeObject(Thing, "Thing", 1)({ name: "a" }))).toEqual({ name: "a" });

    const error = await Effect.runPromise(Effect.flip(decodeObject(Thing, "Thing", 1)({ name: "" })));
    expect(error).toBeInstanceOf(InvalidObject);
    expect(error.object).toBe("Thing");
    expect(error.id).toBe(1);
    expect(error.issue).not.toContain("\n");
    expect(error.issue).not.toBe("");
  });
});

describe("stoppedAt", () => {
  test("says the step, the reason and what was done, copied when it fails", () => {
    const done: Record<string, unknown> = { script: 1 };
    const stop = stoppedAt("Publishing", done);
    done.code = "uploaded";
    const error = stop({ message: "HTTP 500" });
    done.later = true;

    expect(error).toBeInstanceOf(Incomplete);
    expect({ step: error.step, reason: error.reason, completed: error.completed, made: error.made }).toEqual({
      step: "Publishing",
      reason: "HTTP 500",
      completed: { script: 1, code: "uploaded" },
      made: undefined,
    });
    expect("made" in error).toBe(false);
    expect(stoppedAt("Creating", {}, 9)({ message: "no" }).made).toBe(9);
  });
});

/** What an invalid request or a drifted answer reports: which fields, never a value the API sent. */
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import { pathsOf } from "./failures.ts";

const Body = Schema.Struct({
  body: Schema.Struct({
    name: Schema.String,
    autoScaling: Schema.Struct({ min: Schema.Number }),
    runtimeType: Schema.String,
  }),
});
const failure = (input: unknown) => {
  try {
    Schema.decodeUnknownSync(Body)(input, { errors: "all" });
  } catch (error) {
    return error as Error;
  }
  throw new Error("decoded");
};

describe("pathsOf", () => {
  test("names every missing field of a request, not just the body", () => {
    expect(pathsOf(failure({ body: { name: "x" } }), true)).toBe(
      "body.autoScaling: missing; body.runtimeType: missing",
    );
  });

  test("an answer's drift is paths only, so nothing the API sent is quoted", () => {
    const detail = pathsOf(failure({ body: { name: "x", autoScaling: null, runtimeType: "secret-value" } }));
    expect(detail).toBe("body.autoScaling");
    expect(detail).not.toContain("secret");
  });
});

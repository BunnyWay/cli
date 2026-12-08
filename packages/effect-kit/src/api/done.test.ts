import { describe, expect, test } from "bun:test";
import { Effect, Exit, Option } from "effect";
import { doneOnAnySuccess, undeclaredSuccessBody } from "./done.ts";
import { ApiDrift, ApiGarbled, ApiRejected } from "./failures.ts";

const drift = (status: number, cause: unknown) =>
  new ApiDrift({ operation: "write", status, cause });

const run = (failure: { readonly _tag: string }) =>
  Effect.runSyncExit(doneOnAnySuccess(Effect.fail(failure)));

describe("doneOnAnySuccess", () => {
  test("an answer the client accepted is done, whatever it carried", () => {
    expect(
      Effect.runSyncExit(doneOnAnySuccess(Effect.succeed({ Id: 1 }))),
    ).toEqual(Exit.void);
  });

  for (const [name, failure] of [
    [
      "an undeclared 2xx with a JSON body",
      drift(200, { _tag: "BunnyUnexpectedStatusError", body: {} }),
    ],
    [
      "an undeclared 2xx with no body",
      drift(202, { _tag: "BunnyUnexpectedStatusError", body: undefined }),
    ],
    [
      "a declared 2xx whose body does not fit",
      drift(204, { _tag: "BunnyDecodeError" }),
    ],
  ] as const) {
    test(`${name} is done`, () => {
      expect(run(failure)).toEqual(Exit.void);
    });
  }

  for (const [name, failure] of [
    [
      "an undeclared 2xx that carries text",
      drift(200, { _tag: "BunnyUnexpectedStatusError", body: "<html>" }),
    ],
    [
      "an undeclared status outside 2xx, below",
      drift(199, { _tag: "BunnyUnexpectedStatusError", body: {} }),
    ],
    [
      "an undeclared status outside 2xx, above",
      drift(300, { _tag: "BunnyUnexpectedStatusError", body: {} }),
    ],
    ["a drift with no cause to read", drift(200, undefined)],
    [
      "a drift whose cause is not one of the client's",
      drift(200, { _tag: "Other", body: {} }),
    ],
    ["a drift whose cause is text", drift(200, "BunnyDecodeError")],
    [
      "a refusal",
      new ApiRejected({ operation: "write", status: 400, message: "no" }),
    ],
    [
      "a garbled 2xx",
      new ApiGarbled({
        operation: "write",
        status: 200,
        contentType: "application/json",
        excerpt: "{",
      }),
    ],
  ] as const) {
    test(`${name} stays the failure it is`, () => {
      expect(run(failure)).toEqual(Exit.fail(failure));
    });
  }
});

describe("undeclaredSuccessBody", () => {
  test("hands over the JSON body of a 2xx the spec does not declare, undecoded", () => {
    const body = { Id: 7, Name: "made" };
    expect(
      undeclaredSuccessBody(
        drift(200, { _tag: "BunnyUnexpectedStatusError", body }),
      ),
    ).toEqual(Option.some(body));
    // No body is a body all the same: the caller's schema decides what it is worth.
    expect(
      undeclaredSuccessBody(
        drift(202, { _tag: "BunnyUnexpectedStatusError", body: undefined }),
      ),
    ).toEqual(Option.some(undefined));
  });

  for (const [name, failure] of [
    [
      "a body that is text",
      drift(200, { _tag: "BunnyUnexpectedStatusError", body: "<html>" }),
    ],
    [
      "a declared status whose body does not fit: the client keeps that body",
      drift(201, { _tag: "BunnyDecodeError", body: { Id: 7 } }),
    ],
    [
      "a status outside 2xx",
      drift(300, { _tag: "BunnyUnexpectedStatusError", body: {} }),
    ],
    ["a drift with no cause", drift(200, undefined)],
    [
      "a refusal",
      new ApiRejected({ operation: "write", status: 400, message: "no" }),
    ],
    [
      "a garbled answer",
      new ApiGarbled({
        operation: "write",
        status: 200,
        contentType: "text/html",
        excerpt: "<html>",
      }),
    ],
  ] as const) {
    test(`gives nothing for ${name}`, () => {
      expect(undeclaredSuccessBody(failure)).toEqual(Option.none());
    });
  }
});

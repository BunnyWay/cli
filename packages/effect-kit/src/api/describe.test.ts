import { describe, expect, test } from "bun:test";
import { Effect, Either, type ParseResult, Schema } from "effect";
import {
  describeCause,
  describeCauseWithStack,
  describeKnownCause,
  fieldProblems,
} from "./describe.ts";
import { withheldNames } from "./redact.ts";

const CANARY = "canary-deployment-key-5f1c";

const Script = Schema.Struct({
  Id: Schema.Number,
  DeploymentKey: Schema.String,
  Zones: Schema.Array(Schema.Struct({ Id: Schema.Number })),
});

const rejected = (input: unknown): ParseResult.ParseError => {
  const result = Schema.decodeUnknownEither(Script)(input, { errors: "all" });
  if (Either.isRight(result)) throw new Error("the fixture decodes");
  return result.left;
};

const parseError = () =>
  rejected({
    Id: "seven",
    DeploymentKey: [CANARY],
    Zones: [{ Id: 1 }, { Id: CANARY }],
  });

describe("fieldProblems", () => {
  test("names each field the schema rejected and what it expected there, never the value found", () => {
    const error = parseError();
    // The message a cause renders for itself quotes the value.
    expect(error.message).toContain(CANARY);
    expect(fieldProblems(error)).toEqual([
      { path: "Id", problem: "is not number" },
      { path: "DeploymentKey", problem: "is not string" },
      { path: "Zones[1].Id", problem: "is not number" },
    ]);
  });

  test("names a missing field", () => {
    expect(fieldProblems(rejected({ Id: 1, Zones: [] }))).toEqual([
      { path: "DeploymentKey", problem: "is missing" },
    ]);
  });
});

describe("describeCause", () => {
  test("a ParseError is its field problems", () => {
    expect(describeCause(parseError())).toBe(
      "Id is not number; DeploymentKey is not string; Zones[1].Id is not number",
    );
  });

  test.each([
    [
      "an error that copied a decode failure's message",
      () => new Error(parseError().message),
    ],
    [
      "an error wrapping one as its cause",
      () => new Error("could not read the script", { cause: parseError() }),
    ],
    [
      "what a nested run throws",
      () => {
        try {
          Effect.runSync(
            Schema.decodeUnknown(Script)({
              Id: 1,
              DeploymentKey: [CANARY],
              Zones: [],
            }),
          );
        } catch (thrown) {
          return thrown;
        }
        throw new Error("the nested run did not throw");
      },
    ],
    [
      "an error whose message is a header line",
      () => new Error(`AccessKey: ${CANARY}`),
    ],
    [
      "an error whose message is JSON",
      () => new Error(`refused {"DeploymentKey":"${CANARY}","Id":7}`),
    ],
    ["a string", () => `DeploymentKey=${CANARY}`],
    [
      "a plain object",
      () => ({ DeploymentKey: CANARY, Token: [CANARY], Id: 7 }),
    ],
  ])("%s is described without the value it quotes", (_name, make) => {
    const cause = make();
    // The control: the raw rendering does hold the canary.
    expect(`${Bun.inspect(cause)} ${JSON.stringify(cause)}`).toContain(CANARY);
    expect(describeCause(cause)).not.toContain("canary");
    expect(describeCauseWithStack(cause)).not.toContain("canary");
    expect(describeCause(cause)).not.toBe("");
  });

  test("an ordinary bug keeps its name and its message", () => {
    expect(describeCause(new TypeError("widgets.get is not a function"))).toBe(
      "TypeError: widgets.get is not a function",
    );
  });

  test("with the stack, the frames follow and the stack's own first line does not", () => {
    const text = describeCauseWithStack(new TypeError("a bug"));
    const [first, second] = text.split("\n");
    expect(first).toBe("TypeError: a bug");
    expect(second).toMatch(/^\s+at /);
    expect(text.match(/a bug/g)).toHaveLength(1);
  });

  test("nothing is said for nothing, and a cycle ends", () => {
    expect(describeCause(undefined)).toBe("no further detail");
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(describeCause(loop).length).toBeLessThan(250);
  });
});

describe("describeKnownCause", () => {
  test("describes a cause whose structure it knows, by field", () => {
    expect(describeKnownCause(parseError())).toBe(
      "Id is not number; DeploymentKey is not string; Zones[1].Id is not number",
    );
  });

  test("leaves out the body of an undeclared status and the message of a transport failure's cause", () => {
    const unexpected = {
      _tag: "BunnyUnexpectedStatusError",
      operation: "removeWidget",
      status: 200,
      body: { Name: "DB_URL", Value: CANARY },
    };
    const drift = {
      _tag: "ApiDrift",
      operation: "removeWidget",
      status: 200,
      cause: unexpected,
    };
    const transport = {
      _tag: "RequestError",
      reason: "Transport",
      request: {
        method: "GET",
        url: `https://api.test/widget/7?token=${CANARY}`,
      },
      cause: new Error(`connect failed for ${CANARY}`),
    };
    // The control: the description made for --verbose does show the body, which no name marks as secret.
    expect(describeCause(unexpected)).toContain(CANARY);
    expect(describeKnownCause(unexpected)).toBe(
      "removeWidget: HTTP 200 is not a status the spec declares",
    );
    expect(describeKnownCause(drift)).toBe(
      "removeWidget: HTTP 200 is not a status the spec declares",
    );
    expect(describeCause(transport)).toContain("connect failed for");
    expect(describeKnownCause(transport)).toBe(
      "RequestError (Transport) on GET https://api.test/widget/7?[redacted]: no further detail",
    );
  });

  test.each([
    ["an error", () => new Error(`AccessKey: ${CANARY}`)],
    [
      "an error wrapping a known cause",
      () => new Error("x", { cause: parseError() }),
    ],
    ["a string", () => CANARY],
    ["a plain object", () => ({ DeploymentKey: CANARY })],
    [
      "an object with a tag it does not know",
      () => ({ _tag: "Other", value: CANARY }),
    ],
    ["nothing", () => undefined],
  ])("says nothing for %s", (_name, make) => {
    expect(describeKnownCause(make())).toBeUndefined();
  });

  test("what a host withholds is left out of the body of an undeclared status, parsed or text, and printed when nothing is withheld", () => {
    const withheld = withheldNames(["Code"]);
    const parsed = {
      _tag: "BunnyUnexpectedStatusError",
      operation: "listReleases",
      status: 202,
      body: { Items: [{ Id: 1, Code: "SOURCE-in-a-listing" }], Note: "kept" },
    };
    const cutShort = {
      ...parsed,
      body: '{"Code":"SOURCE-in-cut-json","Note":"kept","Na',
    };
    for (const failure of [parsed, cutShort]) {
      const drift = { _tag: "ApiDrift", status: 202, cause: failure };
      const described = describeCause(drift, withheld);
      expect(described).not.toContain("SOURCE-");
      expect(described).toContain("kept");
      expect(describeCauseWithStack(drift, withheld)).not.toContain("SOURCE-");
      // The control: with nothing withheld the same description holds the code.
      expect(describeCause(drift)).toContain("SOURCE-");
    }
  });
});

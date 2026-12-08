import { describe, expect, test } from "bun:test";
import {
  ApiDrift,
  type ApiFailure,
  ApiRejected,
  apiClient,
  describeCause,
  untracedBodies,
  withApiFailures,
  withoutAnswerBodies,
} from "@bunny.net/effect-kit/api";
import {
  ExampleApi,
  effectTest,
  exampleFake,
  fakeApi,
} from "@bunny.net/effect-kit/testing";
import { Data, Effect, Redacted, Schema } from "effect";
import {
  failureDetail,
  sharedErrors,
  sharedErrorsFor,
} from "./api-failures.ts";
import { presentedBy } from "./define-effect-command.ts";

class Bare extends Data.TaggedError("PullZoneNotFound")<{
  readonly zone: number;
}> {}

describe("failureDetail", () => {
  test("a failure with nothing to add is its name, with no colon left dangling", () => {
    expect(failureDetail(new Bare({ zone: 7 }))).toBe("PullZoneNotFound");
  });

  test("a refusal carries the API's own message", () => {
    expect(
      failureDetail(
        new ApiRejected({
          operation: "pullZonePublicIndex",
          status: 500,
          message: "Internal server error.",
        }),
      ),
    ).toBe("ApiRejected: Internal server error.");
  });

  test("an answer that does not decode names the operation, the status and the field, and never the value found", () => {
    const cause = Schema.decodeUnknownEither(
      Schema.Struct({ Value: Schema.String }),
    )({ Value: ["CANARY"] });
    if (cause._tag === "Right") throw new Error("the answer decoded");
    const detail = failureDetail(
      new ApiDrift({
        operation: "pullZonePublicIndex",
        status: 200,
        cause: cause.left,
      }),
    );
    expect(detail).toContain("pullZonePublicIndex");
    expect(detail).toContain("HTTP 200");
    expect(detail).toContain("Value");
    expect(detail).not.toContain("CANARY");
  });
});

describe("sharedErrorsFor", () => {
  // An answer under a status the spec does not declare: its body is part of the `--verbose` detail.
  const drift = new ApiDrift({
    operation: "getEdgeScriptReleaseEndpointGetReleases",
    status: 202,
    cause: {
      _tag: "BunnyUnexpectedStatusError",
      operation: "getEdgeScriptReleaseEndpointGetReleases",
      status: 202,
      body: { Items: [{ Id: 1, Code: "SOURCE-of-a-release" }], Note: "kept" },
    },
  });
  const detailOf = (table: typeof sharedErrors): string => {
    const entry = table.ApiDrift;
    const presented = typeof entry === "function" ? entry(drift) : entry;
    return presented.detail ?? "";
  };

  test("a family's withheld names are left out of the detail of a drifted answer", () => {
    const detail = detailOf(sharedErrorsFor(["Code"]));
    expect(detail).not.toContain("SOURCE-");
    expect(detail).toContain("kept");
  });

  test("the control: the table of a family that withholds nothing prints it", () => {
    expect(detailOf(sharedErrors)).toContain("SOURCE-of-a-release");
    expect(detailOf(sharedErrorsFor([]))).toContain("SOURCE-of-a-release");
  });
});

describe("withoutAnswerBodies, read as the CLI prints a failure", () => {
  const CANARY = "canary-in-an-answer-c7e1";
  const MOUNTS = ["in memory", "over a loopback socket"] as const;

  /** A whole answer with the canary where no redaction by name looks for it. */
  const marked = {
    Id: 7,
    Name: "seven",
    OriginUrl: `https://${CANARY}.test/`,
    Rules: [{ Description: CANARY }],
  };

  /** Everything of a failure that reaches a terminal or the error document: the sentence, the hint, the status, the field and the `--verbose` detail. */
  const printed = (failure: ApiFailure): string =>
    JSON.stringify(presentedBy(sharedErrors, failure));
  const inPrint = (failure: ApiFailure): number =>
    printed(failure).split(CANARY).length - 1;
  const inValue = (failure: ApiFailure): number =>
    `${JSON.stringify(failure)}${Bun.inspect(failure, { depth: 20 })}`.split(
      CANARY,
    ).length - 1;

  /** One read of a widget answered with `reply`, its failure taken twice: as it is, and under `withoutAnswerBodies`. */
  const twice = (mountName: (typeof MOUNTS)[number], reply: () => Response) =>
    Effect.gen(function* () {
      const fake = exampleFake();
      const api = fakeApi(fake.handler);
      const mount = yield* mountName === "in memory"
        ? api.inMemory
        : api.served;
      const client = yield* apiClient(
        ExampleApi,
        Effect.succeed({
          credential: Redacted.make("stub-key"),
          baseUrl: mount.baseUrl,
        }),
      ).pipe(Effect.provide(mount.http));
      const read = Effect.flatMap(client, (example) =>
        Effect.suspend(() => {
          fake.answerNext(reply);
          return withApiFailures(example.getWidget({ path: { id: 7 } }));
        }),
      );
      return {
        control: yield* Effect.flip(read),
        stripped: yield* Effect.flip(untracedBodies(withoutAnswerBodies(read))),
      };
    });

  for (const name of MOUNTS) {
    effectTest(
      `${name}: an undeclared 2xx: the control prints the body in its detail, and after the function nothing prints it`,
      () =>
        Effect.gen(function* () {
          const { control, stripped } = yield* twice(name, () =>
            Response.json(marked, { status: 202 }),
          );
          expect(control._tag).toBe("ApiDrift");
          expect(inPrint(control)).toBe(2);
          expect([stripped._tag, inPrint(stripped), inValue(stripped)]).toEqual(
            ["ApiDrift", 0, 0],
          );
          const presentation = presentedBy(sharedErrors, stripped);
          expect(presentation.message).toBe(
            presentedBy(sharedErrors, control).message,
          );
          expect(presentation.detail).toBe(
            "getWidget: HTTP 202 is not a status the spec declares",
          );
        }),
    );

    effectTest(
      `${name}: an undeclared 4xx: the mapper keeps no body of it, so nothing prints it with the function or without; the control is the client's own failure`,
      () =>
        Effect.gen(function* () {
          const { control, stripped } = yield* twice(name, () =>
            Response.json(marked, { status: 418 }),
          );
          expect([control._tag, inPrint(control), inValue(control)]).toEqual([
            "ApiRejected",
            0,
            0,
          ]);
          expect(stripped).toEqual(control);
          expect(printed(stripped)).toBe(
            '{"message":"API request failed (418).","status":418}',
          );
          // The control: what the client fails with before the mapper, described as a defect would be, quotes the body.
          expect(
            describeCause({
              _tag: "BunnyUnexpectedStatusError",
              operation: "getWidget",
              status: 418,
              body: marked,
            }),
          ).toContain(CANARY);
        }),
    );

    effectTest(
      `${name}: a refusal in one of the API's error shapes is its message, and the function leaves it: that is the limit`,
      () =>
        Effect.gen(function* () {
          const { control, stripped } = yield* twice(name, () =>
            Response.json(
              { Field: "Name", Message: `refused: ${CANARY}` },
              { status: 418 },
            ),
          );
          expect(stripped).toEqual(control);
          expect(inPrint(stripped)).toBe(1);
        }),
    );

    effectTest(
      `${name}: a text/plain answer cut short: the control prints its start, and after the function the excerpt is empty`,
      () =>
        Effect.gen(function* () {
          const cut = JSON.stringify(marked).slice(0, -8);
          const { control, stripped } = yield* twice(
            name,
            () =>
              new Response(cut, { headers: { "content-type": "text/plain" } }),
          );
          expect(control._tag).toBe("ApiGarbled");
          // At least once: the excerpt's own redaction of URLs takes some of it.
          expect(inPrint(control)).toBeGreaterThan(0);
          expect(printed(control)).toContain("Body starts with: {");
          expect([stripped._tag, inPrint(stripped), inValue(stripped)]).toEqual(
            ["ApiGarbled", 0, 0],
          );
          expect(presentedBy(sharedErrors, stripped).message).toEndWith(
            "Body starts with: ",
          );
        }),
    );

    effectTest(
      `${name}: JSON that does not parse: nothing of it is printed either way, and the excerpt the control holds is gone`,
      () =>
        Effect.gen(function* () {
          const cut = JSON.stringify(marked).slice(0, -8);
          const { control, stripped } = yield* twice(
            name,
            () =>
              new Response(cut, {
                headers: { "content-type": "application/json" },
              }),
          );
          expect([control._tag, inPrint(control)]).toEqual(["ApiGarbled", 0]);
          expect(inValue(control)).toBeGreaterThan(0);
          expect([stripped._tag, inPrint(stripped), inValue(stripped)]).toEqual(
            ["ApiGarbled", 0, 0],
          );
          expect(printed(stripped)).toBe(printed(control));
        }),
    );

    effectTest(
      `${name}: JSON that parses and does not decode: the fields are named either way, never a value, and the values the control holds are gone`,
      () =>
        Effect.gen(function* () {
          const { control, stripped } = yield* twice(name, () =>
            Response.json({ ...marked, Name: [CANARY], DeploymentKey: 5 }),
          );
          expect([control._tag, inPrint(control)]).toEqual(["ApiDrift", 0]);
          expect(inValue(control)).toBeGreaterThan(0);
          expect([stripped._tag, inPrint(stripped), inValue(stripped)]).toEqual(
            ["ApiDrift", 0, 0],
          );
          expect(printed(stripped)).toBe(printed(control));
          expect(presentedBy(sharedErrors, stripped).detail).toContain(
            "Name is not",
          );
        }),
    );
  }
});

import { describe, expect } from "bun:test";
import { Effect, Schema } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import { describeCause, describeKnownCause } from "./describe.ts";
import { doneOnAnySuccess } from "./done.ts";
import {
  AnswerWithheld,
  ApiDrift,
  ApiGarbled,
  ApiInputRejected,
  ApiRejected,
  ApiUnreachable,
} from "./failures.ts";
import { readAnswer } from "./mapper.ts";
import { withoutAnswerBodies } from "./without-answer-bodies.ts";

/**
 * The function on failures made by hand, one per shape a drift's cause
 * takes. The same failures made by a client over a listener, and read as
 * the CLI prints them, are in the CLI's `api-failures.test.ts`.
 */

const CANARY = "canary-in-an-answer-6b2f";

const count = (value: unknown): number =>
  `${JSON.stringify(value)}${Bun.inspect(value, { depth: 20 })}`.split(CANARY)
    .length - 1;

const failureOf = <E>(effect: Effect.Effect<unknown, E>) =>
  Effect.flip(withoutAnswerBodies(effect));

/** A drift as the mapper makes one for a status the spec does not declare. */
const undeclared = (body: unknown) =>
  new ApiDrift({
    operation: "getWidget",
    status: 202,
    cause: {
      _tag: "BunnyUnexpectedStatusError",
      operation: "getWidget",
      status: 202,
      body,
    },
  });

describe("withoutAnswerBodies", () => {
  effectTest(
    "an answer under an undeclared status: the body leaves the failure, and both descriptions become the one that never held it",
    () =>
      Effect.gen(function* () {
        const drift = undeclared({ Id: 7, OriginUrl: CANARY });
        // The control: the failure as it is describes its body and holds it.
        expect(describeCause(drift)).toContain(CANARY);
        expect(count(drift)).toBeGreaterThan(0);

        const stripped = yield* failureOf(Effect.fail(drift));
        if (!(stripped instanceof ApiDrift)) throw new Error("not a drift");
        expect([stripped.operation, stripped.status]).toEqual([
          "getWidget",
          202,
        ]);
        expect(stripped.cause).toBeInstanceOf(AnswerWithheld);
        expect(describeCause(stripped)).toBe(
          "getWidget: HTTP 202 is not a status the spec declares",
        );
        expect(describeCause(stripped)).toBe(describeKnownCause(drift) ?? "");
        expect(describeKnownCause(stripped)).toBe(describeCause(stripped));
        expect(count(stripped)).toBe(0);
      }),
  );

  effectTest(
    "an answer the client's schema refuses: the fields that do not fit are still named, and the values found leave the failure",
    () =>
      Effect.gen(function* () {
        const refused = Schema.decodeUnknownEither(
          Schema.Struct({ Id: Schema.Number, Name: Schema.String }),
        )({ Id: 7, Name: [CANARY] });
        if (refused._tag === "Right") throw new Error("the answer decoded");
        const drift = new ApiDrift({
          operation: "getWidget",
          status: 200,
          cause: {
            _tag: "BunnyDecodeError",
            operation: "getWidget",
            status: 200,
            cause: refused.left,
          },
        });
        // The control: no description quotes a value, but the failure holds what was found.
        expect(describeCause(drift)).not.toContain(CANARY);
        expect(count(drift)).toBeGreaterThan(0);

        const stripped = yield* failureOf(Effect.fail(drift));
        expect(describeCause(stripped)).toBe(describeCause(drift));
        expect(describeCause(stripped)).toContain("Name is not");
        expect(count(stripped)).toBe(0);
      }),
  );

  effectTest(
    "an answer an adapter's own schema refuses, through readAnswer: the same",
    () =>
      Effect.gen(function* () {
        const read = readAnswer(
          Schema.Struct({ Password: Schema.String }),
          "getZone",
          200,
        )({ Password: [CANARY] });
        const drift = yield* Effect.flip(read);
        expect(count(drift)).toBeGreaterThan(0);
        const stripped = yield* failureOf(read);
        expect(describeCause(stripped)).toBe(describeCause(drift));
        expect(describeCause(stripped)).toContain(
          "getZone: the HTTP 200 answer lacks what the CLI needs: Password is not",
        );
        expect(count(stripped)).toBe(0);
      }),
  );

  effectTest(
    "a drift around a cause the kit does not know, which describeCause would print as JSON: nothing of it is left",
    () =>
      Effect.gen(function* () {
        const drift = new ApiDrift({
          operation: "getWidget",
          status: 200,
          cause: { wrapped: { OriginUrl: CANARY } },
        });
        expect(describeCause(drift)).toContain(CANARY);
        const stripped = yield* failureOf(Effect.fail(drift));
        expect(describeCause(stripped)).toBe("no further detail");
        expect(count(stripped)).toBe(0);
      }),
  );

  effectTest(
    "a garbled answer keeps its operation, status and content type, and its excerpt is empty",
    () =>
      Effect.gen(function* () {
        const garbled = new ApiGarbled({
          operation: "GET /widget/7",
          status: 200,
          contentType: "text/plain",
          excerpt: `{"Id":7,"OriginUrl":"${CANARY}`,
        });
        const stripped = yield* failureOf(Effect.fail(garbled));
        expect(stripped).toEqual(
          new ApiGarbled({
            operation: "GET /widget/7",
            status: 200,
            contentType: "text/plain",
            excerpt: "",
          }),
        );
        expect(count(stripped)).toBe(0);
      }),
  );

  effectTest("applied twice, it is what it is applied once", () =>
    Effect.gen(function* () {
      const once = yield* failureOf(
        Effect.fail(undeclared({ OriginUrl: CANARY })),
      );
      const twice = yield* failureOf(Effect.fail(once));
      expect(twice).toBe(once);
    }),
  );

  effectTest(
    "every other failure is handed back as the object it was, and a success is untouched",
    () =>
      Effect.gen(function* () {
        class Foreign {
          readonly _tag = "Foreign";
        }
        const others = [
          new ApiRejected({
            operation: "addWidget",
            status: 400,
            message: "A widget with this name already exists.",
            field: "Name",
          }),
          new ApiUnreachable({
            operation: "GET /widget/7",
            code: "ECONNRESET",
          }),
          new ApiInputRejected({
            operation: "addWidget",
            paths: ["body.Name"],
          }),
          new Foreign(),
        ];
        for (const failure of others) {
          expect(yield* failureOf(Effect.fail(failure))).toBe(failure);
        }
        expect(yield* withoutAnswerBodies(Effect.succeed(7))).toBe(7);
      }),
  );

  effectTest(
    "it is applied after doneOnAnySuccess, which reads what it removes: the other way round the write stays a failure, never a false done",
    () =>
      Effect.gen(function* () {
        const answered = Effect.fail(undeclared({ Id: 7, OriginUrl: CANARY }));
        yield* withoutAnswerBodies(doneOnAnySuccess(answered));
        const wrongOrder = yield* Effect.flip(
          doneOnAnySuccess(withoutAnswerBodies(answered)),
        );
        expect(wrongOrder._tag).toBe("ApiDrift");
        expect(count(wrongOrder)).toBe(0);
      }),
  );

  effectTest(
    "a body that names the stand-in's tag is no stand-in: it is described as any other body, redacted",
    () =>
      Effect.gen(function* () {
        const forged = undeclared({
          _tag: "AnswerWithheld",
          description: "written by the answer",
          Password: CANARY,
        });
        const described = describeCause(forged);
        expect(described).toContain('"description":"written by the answer"');
        expect(described).toContain('"Password":"[redacted]"');
        expect(described).not.toContain(CANARY);
        yield* Effect.void;
      }),
  );
});

import { describe, expect } from "bun:test";
import { Progress } from "@bunny.net/effect-kit";
import { effectTest, recordingProgress } from "@bunny.net/effect-kit/testing";
import { Effect, Fiber, Layer, Option, TestClock } from "effect";
import { Output } from "@/core/effect/output.ts";
import {
  type CapturedLine,
  capturedOutput,
} from "@/core/effect/testing/captured-output.ts";
import { TlsProbe, type TlsProbeResult } from "@/core/effect/tls-probe.ts";
import { checkHttps, issuedLine } from "./https-check.ts";

/** The check after a certificate is issued, on a probe that answers what the test says. */

const world = (answers: ReadonlyArray<TlsProbeResult>) => {
  const captured = capturedOutput();
  const progress = recordingProgress();
  const probed: string[] = [];
  const layer = Layer.mergeAll(
    Layer.succeed(Output, captured.output),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(TlsProbe, {
      probe: (hostname) =>
        Effect.sync(() => {
          const answer = answers[probed.length];
          probed.push(hostname);
          if (answer === undefined)
            throw new Error("the probe was asked once too often");
          return answer;
        }),
    }),
  );
  return { captured, progress, probed, layer };
};

const LIVE: CapturedLine = {
  channel: "log",
  text: "  Live at: https://shop.example.com",
};
const WARNING: ReadonlyArray<CapturedLine> = [
  {
    channel: "warn",
    text: "HTTPS for shop.example.com isn't serving a valid certificate yet.",
  },
  {
    channel: "dim",
    text: "  Fresh certificates can take a minute to reach the edge. If this persists, another hostname (often a wildcard on a different pull zone) may be answering for this name.",
  },
  {
    channel: "dim",
    text: "  Check again with: curl -vI https://shop.example.com",
  },
];

describe("the HTTPS check", () => {
  for (const answer of ["ok", "unreachable"] as const) {
    effectTest.clocked(
      `a probe that answers "${answer}" says the hostname is live, after one probe and no wait`,
      () =>
        Effect.gen(function* () {
          const { captured, probed, progress, layer } = world([answer]);
          yield* checkHttps("shop.example.com").pipe(Effect.provide(layer));
          expect(captured.lines()).toEqual([LIVE]);
          expect(probed).toEqual(["shop.example.com"]);
          expect(progress.events()).toEqual([
            { event: "started", label: "Verifying HTTPS..." },
            { event: "ended", label: "Verifying HTTPS..." },
          ]);
        }),
    );
  }

  effectTest.clocked(
    "a bad certificate is probed once more, five seconds later and not before; fine then is live",
    () =>
      Effect.gen(function* () {
        const { captured, probed, layer } = world(["bad-certificate", "ok"]);
        const fiber = yield* Effect.fork(
          checkHttps("shop.example.com").pipe(Effect.provide(layer)),
        );
        yield* TestClock.adjust("4999 millis");
        expect(probed.length).toBe(1);
        expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(fiber);
        expect(probed.length).toBe(2);
        expect(captured.lines()).toEqual([LIVE]);
      }),
  );

  effectTest.clocked(
    "a bad certificate twice is a warning with how to look again, and no live line; it is not probed a third time",
    () =>
      Effect.gen(function* () {
        const { captured, probed, layer } = world([
          "bad-certificate",
          "bad-certificate",
        ]);
        const fiber = yield* Effect.fork(
          checkHttps("shop.example.com").pipe(Effect.provide(layer)),
        );
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(fiber);
        expect(probed.length).toBe(2);
        expect(captured.lines()).toEqual(WARNING);
      }),
  );

  effectTest.clocked(
    "a bad certificate and then no answer at all is live, as no answer is the first time",
    () =>
      Effect.gen(function* () {
        const { captured, layer } = world(["bad-certificate", "unreachable"]);
        const fiber = yield* Effect.fork(
          checkHttps("shop.example.com").pipe(Effect.provide(layer)),
        );
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(fiber);
        expect(captured.lines()).toEqual([LIVE]);
      }),
  );

  effectTest.clocked(
    "a wildcard has no name to probe: nothing is probed and nothing is said",
    () =>
      Effect.gen(function* () {
        const { captured, probed, progress, layer } = world([]);
        yield* checkHttps("*.example.com").pipe(Effect.provide(layer));
        expect(probed).toEqual([]);
        expect(captured.lines()).toEqual([]);
        expect(progress.events()).toEqual([]);
      }),
  );
});

describe("the issued line", () => {
  effectTest("says whether HTTPS was forced", () =>
    Effect.sync(() => {
      expect(issuedLine("shop.example.com", true)).toBe(
        "SSL certificate issued for shop.example.com and HTTPS forced.",
      );
      expect(issuedLine("shop.example.com", false)).toBe(
        "SSL certificate issued for shop.example.com.",
      );
    }),
  );
});

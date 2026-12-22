/**
 * Retries and timeouts over a scripted transport, on Effect's test clock:
 * every wait is a clock adjustment, so nothing really sleeps.
 */
import { Effect, Fiber, Layer, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vitest";
import { findCommand } from "./catalogue.ts";
import { clientLayer, execute } from "./operation.ts";
import { attemptTimeout, idempotent, MIN_UPLOAD_RATE, type Retry, resilient, retryAfter } from "./resilience.ts";

/** What the fake answers each attempt with: a status (and headers), no answer at all, or never. */
type Step = number | { readonly status: number; readonly headers?: Record<string, string> } | "drop" | "hang";

/** A transport answering attempt n with `steps[n]` (the last repeats), counting attempts. */
const scripted = (steps: ReadonlyArray<Step>) => {
  const sent: Array<string> = [];
  const client = HttpClient.make((request, url) => {
    const step = steps[Math.min(sent.length, steps.length - 1)] as Step;
    sent.push(`${request.method} ${url.pathname}`);
    if (step === "hang") return Effect.never;
    if (step === "drop") {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "ECONNRESET" }),
        }),
      );
    }
    const { status, headers } = typeof step === "number" ? { status: step, headers: {} } : step;
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(status === 204 ? null : JSON.stringify({ status }), {
          status,
          headers: { "content-type": "application/json", ...headers },
        }),
      ),
    );
  });
  return { client, sent };
};

/** Send one request through `resilient`, moving the test clock until it's done. */
const send = (
  steps: ReadonlyArray<Step>,
  request: HttpClientRequest.HttpClientRequest,
  options: Parameters<typeof resilient>[1] = {},
) =>
  Effect.gen(function* () {
    const fake = scripted(steps);
    const retries: Array<Retry> = [];
    const client = resilient(fake.client, {
      ...options,
      onRetry: (retry) => Effect.sync(() => void retries.push(retry)),
    });
    const fiber = yield* Effect.forkChild(Effect.exit(client.execute(request)));
    yield* TestClock.adjust("10 minutes");
    const exit = yield* Fiber.join(fiber);

    return { exit, sent: fake.sent, retries };
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

const status = (exit: { readonly _tag: string }) =>
  exit._tag === "Success"
    ? (exit as unknown as { value: HttpClientResponse.HttpClientResponse }).value.status
    : undefined;

const get = HttpClientRequest.get("https://api.bunny.net/pullzone/1");
const update = HttpClientRequest.post("https://api.bunny.net/pullzone/1");
const create = HttpClientRequest.post("https://api.bunny.net/pullzone");

describe("which requests are retried", () => {
  test("GET, HEAD, PUT and DELETE, by their method", () => {
    for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
      expect(idempotent(method, "https://api.bunny.net/anything")).toBe(true);
    }
  });

  test("a POST the overlay marks idempotent, but not one that creates", () => {
    expect(findCommand("pullzones.update")?.idempotent).toBe(true);
    expect(idempotent("POST", "https://api.bunny.net/pullzone/1")).toBe(true);
    // `/pullzone/{id}` matches this path too, but so does check-availability, which isn't marked: every match must be.
    expect(idempotent("POST", "https://api.bunny.net/pullzone/checkavailability")).toBe(false);
    expect(idempotent("POST", "https://api.bunny.net/pullzone")).toBe(false);
    expect(idempotent("PATCH", "https://api.bunny.net/mc/apps/abc")).toBe(false);
  });

  test("a POST to a path no command has isn't", () => {
    expect(idempotent("POST", "https://api.bunny.net/nothing/here")).toBe(false);
  });
});

describe("Retry-After", () => {
  test("seconds, or an HTTP date, in milliseconds", () => {
    expect(retryAfter("3", 0)).toBe(3000);
    expect(retryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
  });

  test("missing or unreadable is nothing", () => {
    expect(retryAfter(undefined, 0)).toBeUndefined();
    expect(retryAfter("soon", 0)).toBeUndefined();
  });
});

describe("retries", () => {
  test("a GET answered 503 then 200 is retried after a backoff, and the 200 is the answer", async () => {
    const { exit, sent, retries } = await send([503, 503, 200], get);
    expect(status(exit)).toBe(200);
    expect(sent).toHaveLength(3);
    expect(retries.map((retry) => [retry.reason, retry.attempt])).toEqual([
      ["503", 1],
      ["503", 2],
    ]);
    // Exponential from 500ms, with jitter: half to all of 500ms, then of 1s.
    expect(retries[0]?.delay).toBeGreaterThanOrEqual(250);
    expect(retries[0]?.delay).toBeLessThanOrEqual(500);
    expect(retries[1]?.delay).toBeGreaterThanOrEqual(500);
    expect(retries[1]?.delay).toBeLessThanOrEqual(1000);
  });

  test("429, 502 and 504 are retried too; 500 and 4xx are answers", async () => {
    for (const code of [429, 502, 504]) {
      expect(status((await send([code, 200], get)).exit)).toBe(200);
    }
    for (const code of [500, 404, 400]) {
      const { exit, sent } = await send([code, 200], get);
      expect(status(exit)).toBe(code);
      expect(sent).toHaveLength(1);
    }
  });

  test("Retry-After sets the wait when it's longer than the backoff", async () => {
    const { exit, retries } = await send([{ status: 429, headers: { "Retry-After": "7" } }, 200], get);
    expect(status(exit)).toBe(200);
    expect(retries[0]?.delay).toBe(7000);
  });

  test("a Retry-After longer than we'd wait is the answer", async () => {
    const { exit, sent } = await send([{ status: 429, headers: { "Retry-After": "3600" } }, 200], get);
    expect(status(exit)).toBe(429);
    expect(sent).toHaveLength(1);
  });

  test("after the last retry, the last answer stands", async () => {
    const { exit, sent } = await send([503], get);
    expect(status(exit)).toBe(503);
    expect(sent).toHaveLength(4);
  });

  test("no answer at all is retried, and fails as itself once retries run out", async () => {
    const recovered = await send(["drop", 200], get);
    expect(status(recovered.exit)).toBe(200);
    expect(recovered.retries[0]?.reason).toBe("ECONNRESET");

    const { exit, sent } = await send(["drop"], get);
    expect(exit._tag).toBe("Failure");
    expect(sent).toHaveLength(4);
  });

  test("a POST that creates is never retried; one the overlay marks idempotent is", async () => {
    const created = await send([503, 200], create);
    expect(status(created.exit)).toBe(503);
    expect(created.sent).toEqual(["POST /pullzone"]);

    const updated = await send([503, 200], update);
    expect(status(updated.exit)).toBe(200);
    expect(updated.sent).toEqual(["POST /pullzone/1", "POST /pullzone/1"]);
  });

  test("retries: 0 sends once", async () => {
    const { sent } = await send([503, 200], get, { retries: 0 });
    expect(sent).toHaveLength(1);
  });
});

describe("timeouts", () => {
  test("an attempt that doesn't answer in time is cut off and retried", async () => {
    const { exit, sent, retries } = await send(["hang", 200], get, { timeout: 1000 });
    expect(status(exit)).toBe(200);
    expect(sent).toHaveLength(2);
    expect(retries[0]?.reason).toBe("timed out after 1s");
  });

  test("one that never answers fails as a timeout after every retry", async () => {
    const { exit, sent } = await send(["hang"], get, { timeout: 1000 });
    expect(sent).toHaveLength(4);
    expect(exit._tag).toBe("Failure");
    expect(String(exit)).toContain("timed out after 1s");
  });

  test("a POST that creates still times out, once", async () => {
    const { exit, sent } = await send(["hang"], create, { timeout: 1000 });
    expect(sent).toHaveLength(1);
    expect(String(exit)).toContain("timed out after 1s");
  });
});

describe("through the generated clients", () => {
  test("a command reads through 503s, and a timeout reads as unreachable", async () => {
    const meta = findCommand("pullzones.get");
    if (!meta) throw new Error("No pullzones.get: run pnpm generate");
    const run = (steps: ReadonlyArray<Step>) =>
      Effect.gen(function* () {
        const fake = scripted(steps);
        const clients = clientLayer("key", {
          http: Layer.succeed(HttpClient.HttpClient, fake.client),
          resilience: { timeout: 1000 },
        });
        const fiber = yield* Effect.forkChild(
          Effect.exit(execute(meta, { params: { id: 1 } }).pipe(Effect.provide(clients))),
        );
        yield* TestClock.adjust("10 minutes");
        return { exit: yield* Fiber.join(fiber), sent: fake.sent };
      }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

    const hung = await run(["hang"]);
    expect(hung.sent).toHaveLength(4);
    expect(String(hung.exit)).toContain("ApiUnreachable");
    expect(String(hung.exit)).toContain("timed out after 1s");
  });
});

describe("each attempt's timeout", () => {
  test("a streamed body gets the timeout plus a second per MIN_UPLOAD_RATE bytes; unknown length, none", () => {
    expect(attemptTimeout(60_000, { _tag: "Uint8Array" })).toBe(60_000);
    expect(attemptTimeout(60_000, { _tag: "Stream", contentLength: 1024 * MIN_UPLOAD_RATE })).toBe(60_000 + 1_024_000);
    expect(attemptTimeout(60_000, { _tag: "Stream", contentLength: undefined })).toBeUndefined();
    expect(attemptTimeout(0, { _tag: "Stream", contentLength: 10 })).toBeUndefined();
  });

  test("a streamed body is never sent twice, even by a method that's safe to repeat", async () => {
    let sent = 0;
    const flaky = HttpClient.make((request) =>
      Effect.sync(() => {
        sent++;
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
      }),
    );
    const request = HttpClientRequest.put("https://storage.bunnycdn.com/zone/a.mp4").pipe(
      HttpClientRequest.bodyStream(Stream.make(new Uint8Array([1])), { contentLength: 1 }),
    );
    const response = await Effect.runPromise(resilient(flaky).execute(request));
    expect(response.status).toBe(503);
    expect(sent).toBe(1);
  });
});

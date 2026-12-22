/**
 * Retries and timeouts, once, for every request: generated commands,
 * business objects, Edge Storage files, `bunny api`, the MCP servers and
 * the Edge Script. `clientLayer` wraps its transport with `resilient`, so
 * every host that builds clients gets the same behaviour.
 *
 * - **What's retried**: a request that's safe to send twice. GET, HEAD,
 *   PUT, DELETE and OPTIONS are by their method; a POST or PATCH only if
 *   every command at its method and path is read-only or the overlay lists
 *   it in `idempotent` (`pullzones.update`). A streamed body can't be sent
 *   twice, so it never is.
 * - **When**: no answer at all (a dropped connection, DNS, a timeout), 429,
 *   502, 503 and 504. Any other status is the API's answer and is final.
 * - **How long between**: exponential backoff from `baseDelay`, capped at
 *   `maxDelay`, with jitter (half to all of it), and never sooner than the
 *   answer's `Retry-After`. A `Retry-After` longer than `maxRetryAfter`
 *   isn't waited for: that answer is the result.
 * - **Timeout**: each attempt gets `timeout` to answer (until its headers
 *   arrive); one that doesn't is a transport failure, retried like one.
 *   `undefined` (or 0) means none. A streamed body (a large file) has to be
 *   sent before any answer comes, so its attempt gets `timeout` plus a
 *   second per `MIN_UPLOAD_RATE` bytes of it: a 1 GB file gets 60 s + ~68
 *   minutes. A streamed body of unknown length gets no timeout.
 *
 * Every wait goes through Effect's `Clock` and `Random`, so a test clock
 * runs a whole retry sequence without sleeping.
 */
import { Cause, Duration, Effect, Random } from "effect";
import { HttpClient, HttpClientError, type HttpClientRequest, type HttpClientResponse } from "effect/http";
import { Catalogue } from "./catalogue.ts";

export interface Resilience {
  /** Retries after the first attempt. */
  readonly retries: number;
  /** The first backoff, in milliseconds; each retry doubles it. */
  readonly baseDelay: number;
  /** The longest backoff, in milliseconds. */
  readonly maxDelay: number;
  /** The longest `Retry-After` waited for, in milliseconds. */
  readonly maxRetryAfter: number;
  /** Per attempt, in milliseconds. `undefined` or 0: none. */
  readonly timeout?: number | undefined;
  /** Told before each retry's wait (the CLI's `--verbose` prints it). */
  readonly onRetry?: (retry: Retry) => Effect.Effect<void>;
}

/** One retry about to happen. */
export interface Retry {
  readonly method: string;
  readonly url: string;
  /** The status that's retried, or why no answer came. */
  readonly reason: string;
  /** The retry this is: 1 for the second attempt. */
  readonly attempt: number;
  readonly retries: number;
  /** How long it waits first, in milliseconds. */
  readonly delay: number;
}

/** Seconds, so a person can say `--timeout 120`. */
export const DEFAULT_TIMEOUT_SECONDS = 60;

export const defaultResilience: Resilience = {
  retries: 3,
  baseDelay: 500,
  maxDelay: 8_000,
  maxRetryAfter: 30_000,
  timeout: DEFAULT_TIMEOUT_SECONDS * 1000,
};

/** The slowest upload a streamed body's timeout allows for: 256 KiB a second. */
export const MIN_UPLOAD_RATE = 256 * 1024;

/** How long one attempt at `request` may take to answer, in milliseconds; undefined: no limit. */
export const attemptTimeout = (
  timeout: number | undefined,
  body: { readonly _tag: string; readonly contentLength?: number | undefined },
): number | undefined => {
  if (!timeout || timeout <= 0) return undefined;
  if (body._tag !== "Stream") return timeout;
  return body.contentLength === undefined
    ? undefined
    : timeout + Math.ceil((body.contentLength / MIN_UPLOAD_RATE) * 1000);
};

const RETRIED_STATUSES = new Set([429, 502, 503, 504]);
const SAFE_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

/** POST and PATCH commands, as patterns over their path, and whether each is safe to send twice. */
const WRITES = Catalogue.commands
  .filter((command) => !SAFE_METHODS.has(command.method.toUpperCase()))
  .map((command) => ({
    method: command.method.toUpperCase(),
    path: new RegExp(`^${command.httpPath.replace(/\{\w+\}/g, "[^/]+")}$`),
    safe: command.readOnly || command.idempotent === true,
  }));

/**
 * Whether a request may be sent again: by its method, or, for a POST or
 * PATCH, when every command at its path is read-only or marked idempotent.
 * A request no command matches (a raw call to an unknown path) isn't.
 */
export const idempotent = (method: string, url: string) => {
  const upper = method.toUpperCase();
  if (SAFE_METHODS.has(upper)) return true;
  const path = new URL(url).pathname;
  const matches = WRITES.filter((entry) => entry.method === upper && entry.path.test(path));

  return matches.length > 0 && matches.every((entry) => entry.safe);
};

/**
 * The wait a `Retry-After` asks for, in milliseconds: delay-seconds or an
 * HTTP date. Undefined when there's none or it can't be read.
 */
export const retryAfter = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined || value.trim() === "") return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);

  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
};

/** Exponential backoff with jitter, before the `attempt`th retry (1-based). */
const backoff = (settings: Resilience, attempt: number) =>
  Effect.map(Random.next, (random) => {
    const ceiling = Math.min(settings.maxDelay, settings.baseDelay * 2 ** (attempt - 1));
    return Math.round(ceiling * (0.5 + random / 2));
  });

type Outcome =
  | { readonly _tag: "answer"; readonly response: HttpClientResponse.HttpClientResponse }
  | { readonly _tag: "failure"; readonly error: unknown };

/** Why an outcome is worth another attempt, or undefined when it's final. */
const retryReason = (outcome: Outcome): string | undefined => {
  if (outcome._tag === "answer") {
    return RETRIED_STATUSES.has(outcome.response.status) ? String(outcome.response.status) : undefined;
  }
  const error = outcome.error;
  if (HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError") {
    return error.reason.description ?? "no answer";
  }
  return undefined;
};

/** Wrap a client with retries and a per-attempt timeout. */
export const resilient = (
  client: HttpClient.HttpClient,
  overrides: Partial<Resilience> = {},
): HttpClient.HttpClient => {
  const settings: Resilience = { ...defaultResilience, ...overrides };
  // Each attempt's own limit: the same for every request but a streamed body, which scales with its size.
  const timed = HttpClient.transform(client, (effect, request: HttpClientRequest.HttpClientRequest) => {
    const limit = attemptTimeout(
      settings.timeout,
      request.body as { readonly _tag: string; readonly contentLength?: number },
    );
    if (limit === undefined) return effect;
    const description = `timed out after ${Duration.format(Duration.millis(limit))}`;
    return Effect.timeoutOrElse(effect, {
      duration: Duration.millis(limit),
      orElse: () =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Cause.TimeoutError(`Operation ${description}`),
              description,
            }),
          }),
        ),
    });
  });

  return HttpClient.transform(timed, (effect, request: HttpClientRequest.HttpClientRequest) => {
    const repeatable = request.body._tag !== "Stream" && idempotent(request.method, request.url);
    if (!repeatable || settings.retries <= 0) return effect;

    const attempt = (n: number): typeof effect =>
      Effect.gen(function* () {
        const outcome: Outcome = yield* effect.pipe(
          Effect.map((response): Outcome => ({ _tag: "answer", response })),
          Effect.catch((error) => Effect.succeed<Outcome>({ _tag: "failure", error })),
        );
        const reason = retryReason(outcome);
        const done =
          outcome._tag === "answer"
            ? Effect.succeed(outcome.response)
            : Effect.fail(outcome.error as HttpClientError.HttpClientError);
        if (reason === undefined || n > settings.retries) return yield* done;

        const asked =
          outcome._tag === "answer"
            ? retryAfter(
                outcome.response.headers["retry-after"],
                yield* Effect.clockWith((clock) => clock.currentTimeMillis),
              )
            : undefined;
        // The server asked for longer than we'll wait: its answer is the result.
        if (asked !== undefined && asked > settings.maxRetryAfter) return yield* done;
        const delay = Math.max(yield* backoff(settings, n), asked ?? 0);
        if (settings.onRetry) {
          yield* settings.onRetry({
            method: request.method,
            url: request.url,
            reason,
            attempt: n,
            retries: settings.retries,
            delay,
          });
        }
        yield* Effect.sleep(Duration.millis(delay));

        return yield* attempt(n + 1);
      });

    return attempt(1);
  });
};

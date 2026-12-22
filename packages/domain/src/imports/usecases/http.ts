/** Calling a source's API through `Web`: rate limits and retries, its JSON read with the parts an adapter needs. */
import { ApiRejected, CommandInputError } from "@bunny.net/catalogue";
import { Clock, Duration, Effect, Result, type Schema } from "effect";
import {
  Progress,
  sendWeb,
  type Web,
  type WebAnswer,
  type WebFailed,
  type WebMethod,
  webText,
} from "../../kernel/ports/index.ts";
import type { WaitTimedOut } from "../../kernel/wait.ts";
import { decodeAs } from "../mapping.ts";
import { withoutSignatures } from "../model.ts";

/** Tries again for a request a source answered 429 or 5xx, or didn't answer. */
const SOURCE_RETRIES = 5;
/** A page of a large library can take a source over a minute. */
const SOURCE_TIMEOUT = Duration.seconds(120);

const sourceFailure = (label: string, answer: WebAnswer, hint?: string): ApiRejected | CommandInputError => {
  const text = withoutSignatures(webText(answer)).slice(0, 200);
  if (answer.status === 401 || answer.status === 403) {
    return new CommandInputError({
      message: `${label} refused the credentials (HTTP ${answer.status})`,
      hint: hint ?? `Check the ${label} credentials: see \`bunny stream import sources\` for which it takes.`,
    });
  }
  return new ApiRejected({ operation: label, status: answer.status, reason: text });
};

/** What a source call can fail with. */
export type SourceFailure = ApiRejected | CommandInputError | WebFailed | WaitTimedOut;

interface Call {
  readonly method?: WebMethod;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Changes nothing although it isn't a GET (a token exchange). */
  readonly readOnly?: boolean;
  /** A 404 is an answer (gone at the source), not a failure. */
  readonly missingOk?: boolean;
}

/** Seconds a 429 asks to wait: its `Retry-After`, or 30, up to 5 minutes. */
const askedToWait = (answer: WebAnswer) => {
  const asked = Number.parseInt(answer.headers["retry-after"] ?? "", 10);
  return Number.isNaN(asked) ? 30 : Math.min(Math.max(asked, 1), 300);
};

/**
 * One request to a source. A 429 waits as long as it asks; a 5xx or a
 * dropped connection backs off, unless the request changes something. A
 * request that timed out isn't sent again. 401 and 403 say which credentials.
 */
export const call = (
  label: string,
  { missingOk, method = "GET", ...request }: Call,
  hint?: string,
): Effect.Effect<WebAnswer, SourceFailure, Web> =>
  Effect.gen(function* () {
    const progress = yield* Progress;
    const repeatable = method === "GET" || method === "HEAD" || request.readOnly === true;
    for (let tries = 0; ; tries++) {
      const start = yield* Clock.currentTimeMillis;
      const sent = yield* Effect.result(sendWeb({ timeout: SOURCE_TIMEOUT, method, ...request }));
      const again = tries < SOURCE_RETRIES;
      const backoff = Effect.sleep(Duration.seconds(Math.min(2 ** tries, 30)));
      if (Result.isFailure(sent)) {
        const timedOut = (yield* Clock.currentTimeMillis) - start >= Duration.toMillis(SOURCE_TIMEOUT);
        if (!again || !repeatable || timedOut) return yield* sent.failure;
        yield* backoff;
        continue;
      }
      const answer = sent.success;
      if (again && answer.status === 429) {
        const seconds = askedToWait(answer);
        yield* progress.report({ _tag: "Noted", message: `${label} is rate limiting: waiting ${seconds}s` });
        yield* Effect.sleep(Duration.seconds(seconds));
        continue;
      }
      if (again && repeatable && [500, 502, 503, 504].includes(answer.status)) {
        yield* backoff;
        continue;
      }
      if (answer.status < 300 || (missingOk && answer.status === 404)) return answer;
      return yield* sourceFailure(label, answer, hint);
    }
  });

/** A source's JSON answer, read with the parts the adapter needs. */
export const json = <S extends Schema.Top>(label: string, answer: WebAnswer, schema: S) =>
  Effect.suspend(() => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(webText(answer));
    } catch {
      return Effect.fail(new ApiRejected({ operation: label, status: answer.status, reason: "the answer isn't JSON" }));
    }
    return decodeAs(schema)(parsed).pipe(
      Effect.mapError((reason) => new ApiRejected({ operation: label, status: answer.status, reason })),
    );
  });

/** One thing a source holds, read as JSON; none when the source says it's gone (404). */
export const found = <S extends Schema.Top>(
  label: string,
  request: Omit<Call, "missingOk">,
  schema: S,
  hint?: string,
) =>
  Effect.flatMap(call(label, { ...request, missingOk: true }, hint), (answer) =>
    answer.status === 404 ? Effect.succeed(undefined) : json(label, answer, schema),
  );

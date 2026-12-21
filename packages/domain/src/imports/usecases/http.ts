/** Calling a source's API through `Web`: retries with backoff, its JSON read with the parts an adapter needs. */
import { ApiRejected, CommandInputError } from "@bunny.net/catalogue";
import { Data, Duration, Effect, Schedule, type Schema } from "effect";
import {
  sendWeb,
  type Web,
  type WebAnswer,
  type WebFailed,
  type WebMethod,
  webText,
} from "../../kernel/ports/index.ts";
import type { WaitTimedOut } from "../../kernel/wait.ts";
import { decodeAs } from "../mapping.ts";

/** Tries for a request a source answered 429 or 5xx, or didn't answer. */
const SOURCE_TRIES = 4;

const sourceFailure = (label: string, answer: WebAnswer, hint?: string): ApiRejected | CommandInputError => {
  const text = webText(answer).slice(0, 200);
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

/** A 429 or 5xx: tried again, then reported. */
class SourceBusy extends Data.TaggedError("SourceBusy")<{ readonly answer: WebAnswer }> {}

/** One request to a source: 429, 5xx and no answer are retried with backoff; 401/403 say which credentials. */
export const call = (
  label: string,
  { missingOk, method, ...request }: Call,
  hint?: string,
): Effect.Effect<WebAnswer, SourceFailure, Web> =>
  sendWeb({ method: method ?? "GET", ...request }).pipe(
    Effect.flatMap(
      (answer): Effect.Effect<WebAnswer, SourceBusy> =>
        answer.status === 429 || answer.status >= 500
          ? Effect.fail(new SourceBusy({ answer }))
          : Effect.succeed(answer),
    ),
    Effect.retry({ times: SOURCE_TRIES - 1, schedule: Schedule.exponential(Duration.seconds(1)) }),
    Effect.catchTag("SourceBusy", (busy) => Effect.fail(sourceFailure(label, busy.answer, hint))),
    Effect.flatMap((answer) =>
      answer.status < 300 || (missingOk && answer.status === 404)
        ? Effect.succeed(answer)
        : Effect.fail(sourceFailure(label, answer, hint)),
    ),
  );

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

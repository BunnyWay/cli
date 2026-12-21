/**
 * The port to what a public URL answers with: its status and headers, never
 * its body. It's how a use case checks what the edge serves (a site's
 * `X-Bunny-Deploy`, a certificate now in place), which the bunny.net API
 * can't say. Not `Api`: that's the account's API, with the account's key;
 * this is anyone's view of a public URL, with no credentials at all.
 *
 * `probeHttp` needs no Node, only an `HttpClient`, so it sits here beside the
 * port and runs wherever the domain does (the CLI gives it its transport, so
 * `--verbose` traces probes and tests can fake them). A probe only reads, so
 * a dry run probes as a real run would; `wait` doesn't poll in one anyway.
 */
import { Context, Data, Duration, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export interface ProbeAnswer {
  readonly status: number;
  /** Header names in lower case: `x-bunny-deploy`. */
  readonly headers: Readonly<Record<string, string>>;
}

/** No answer: the host didn't resolve, refused, or took longer than `PROBE_TIMEOUT`. */
export class ProbeFailed extends Data.TaggedError("ProbeFailed")<{ readonly url: string; readonly reason: string }> {
  override get message() {
    return `No answer from ${this.url}: ${this.reason}`;
  }
}

export interface ProbeService {
  readonly get: (url: string) => Effect.Effect<ProbeAnswer, ProbeFailed>;
}

export class Probe extends Context.Service<Probe, ProbeService>()("@bunny.net/domain/Probe") {}

/** How long one probe may take: the real CLI's. */
export const PROBE_TIMEOUT = Duration.seconds(4);

/**
 * A GET over the `HttpClient` it's given, reading only the status and
 * headers. Nothing cached (`no-store`), redirects not followed (a redirect's
 * own headers are the answer), no credentials: the request carries only
 * what's set here, whatever client it goes through.
 */
export const probeHttp: Layer.Layer<Probe, never, HttpClient.HttpClient> = Layer.effect(
  Probe,
  Effect.map(HttpClient.HttpClient, (client) => ({
    get: (url) =>
      Effect.gen(function* () {
        const response = yield* client.execute(
          HttpClientRequest.get(url, { headers: { "cache-control": "no-cache" } }),
        );
        // The body isn't wanted, but it's drained so the connection is freed.
        yield* Effect.ignore(response.arrayBuffer);
        return { status: response.status, headers: { ...response.headers } };
      }).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store", redirect: "manual" }),
        // Not even trace headers: the URL is anyone's, not ours.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: PROBE_TIMEOUT,
          orElse: () => Effect.fail(new ProbeFailed({ url, reason: `no answer in ${Duration.format(PROBE_TIMEOUT)}` })),
        }),
        Effect.catchTag("HttpClientError", (error) => Effect.fail(new ProbeFailed({ url, reason: error.message }))),
      ),
  })),
);

/**
 * The port over a function, for tests: it gets each URL (recorded in
 * `probed`) and how many came before, and answers, or says nothing came back.
 */
export const probeInMemory = (
  answer: (url: string, call: number) => ProbeAnswer | undefined,
  probed: Array<string> = [],
) =>
  Layer.succeed(Probe, {
    get: (url) =>
      Effect.suspend(() => {
        const answered = answer(url, probed.length);
        probed.push(url);
        return answered ? Effect.succeed(answered) : Effect.fail(new ProbeFailed({ url, reason: "unreachable" }));
      }),
  });

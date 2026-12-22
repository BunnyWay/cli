/**
 * The port to HTTP APIs the catalogue doesn't cover: another video
 * platform an import lists (Vimeo, S3, Mux), and Stream's resumable upload
 * endpoint, which isn't in its spec. Not `Api`: that's bunny.net's API with
 * the account key, and its commands come from the specs. Not `Probe`: a
 * probe only reads a public URL's status and headers; this sends a request
 * with the headers and body the use case gives it, and reads the answer.
 *
 * - `webHttp`: over any `HttpClient` (the CLI's transport, an Edge Script's
 *   fetch), so it needs no Node. Sends only what the request says: no
 *   account key, no trace headers, no cache.
 * - `webPlanning`: for dry runs. A request that changes nothing (`GET`,
 *   `HEAD`, or one marked `readOnly`, like an OAuth token exchange) is sent;
 *   anything else is added to the plan (method and URL without its query,
 *   which can hold a signature) and answered with an empty 204.
 * - `webInMemory`: a function that answers, for tests.
 *
 * Headers are never traced or planned: they carry the other service's
 * credentials.
 */
import { Context, Data, Duration, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { LocalPlan } from "./plan.ts";

export type WebMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface WebRequest {
  readonly method: WebMethod;
  /** An https URL (http only for a local test server). */
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array | string;
  /** Changes nothing although it isn't a GET (an OAuth token exchange), so a dry run sends it too. */
  readonly readOnly?: boolean;
  /** What it does, for a dry run's plan: `upload 64 MB of video 1a2b…`. Default: the method and URL. */
  readonly purpose?: string;
  /** How long it may take. Default: `WEB_TIMEOUT`. */
  readonly timeout?: Duration.Input;
}

export interface WebAnswer {
  readonly status: number;
  /** Header names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** No answer at all: the host didn't resolve, refused, or took longer than the request's timeout. */
export class WebFailed extends Data.TaggedError("WebFailed")<{ readonly url: string; readonly reason: string }> {
  override get message() {
    return `No answer from ${hostOf(this.url)}: ${this.reason}`;
  }
  get hint() {
    return "Check your connection and try again.";
  }
}

export interface WebService {
  readonly send: (request: WebRequest) => Effect.Effect<WebAnswer, WebFailed>;
}

export class Web extends Context.Service<Web, WebService>()("@bunny.net/domain/Web") {}

/** How long one request may take, unless it says otherwise. */
export const WEB_TIMEOUT = Duration.seconds(30);

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** `https://api.vimeo.com/me/videos`: the URL without its query or fragment, which may hold a signature. */
export const withoutQuery = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.replace(/[?#].*$/, "");
  }
};

/** Send a request through the port. */
export const sendWeb = (request: WebRequest) => Web.use((web) => web.send(request));

/** An answer's body as text (UTF-8). */
export const webText = (answer: WebAnswer) => new TextDecoder().decode(answer.body);

/** An answer's body as JSON; `undefined` when it's empty or isn't JSON. */
export const webJson = (answer: WebAnswer): unknown => {
  const text = webText(answer);
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const changesNothing = (request: WebRequest) =>
  request.method === "GET" || request.method === "HEAD" || request.readOnly === true;

/** Over the `HttpClient` it's given. Nothing but what the request says is sent. */
export const webHttp: Layer.Layer<Web, never, HttpClient.HttpClient> = Layer.effect(
  Web,
  Effect.map(HttpClient.HttpClient, (client) => ({
    send: (request) => {
      const timeout = request.timeout ?? WEB_TIMEOUT;
      const base = HttpClientRequest.make(request.method)(request.url, { headers: { ...request.headers } });
      const withBody =
        request.body === undefined
          ? base
          : typeof request.body === "string"
            ? HttpClientRequest.bodyText(base, request.body, request.headers?.["Content-Type"])
            : HttpClientRequest.bodyUint8Array(base, request.body, request.headers?.["Content-Type"]);

      return Effect.gen(function* () {
        const response = yield* client.execute(withBody);
        const body = new Uint8Array(yield* response.arrayBuffer);
        return { status: response.status, headers: { ...response.headers }, body };
      }).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
        // The other service's, not ours: no trace headers.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new WebFailed({
                url: request.url,
                reason: `no answer in ${Duration.format(Duration.fromInputUnsafe(timeout))}`,
              }),
            ),
        }),
        Effect.catchTag("HttpClientError", (error) =>
          Effect.fail(new WebFailed({ url: request.url, reason: error.message })),
        ),
      );
    },
  })),
);

/** For a dry run, over the run's own port: what changes nothing is sent, the rest planned. */
export const webPlanning = (plan: LocalPlan): Layer.Layer<Web, never, Web> =>
  Layer.effect(
    Web,
    Effect.map(Web, (through) => ({
      send: (request) =>
        changesNothing(request)
          ? through.send(request)
          : Effect.sync(() => {
              plan.steps.push(`would ${request.purpose ?? `${request.method} ${withoutQuery(request.url)}`}`);
              return { status: 204, headers: {}, body: new Uint8Array() };
            }),
    })),
  );

/** A recorded request to `webInMemory`, without its body (which may be a large chunk). */
export interface WebCall {
  readonly method: WebMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The body's length in bytes, or its text when it's a string. */
  readonly body?: number | string;
}

/** An answer `webInMemory`'s function may give: its parts, or `WebFailed` for no answer. */
export type WebFake =
  | {
      readonly status?: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly json?: unknown;
      readonly text?: string;
    }
  | WebFailed;

/**
 * The port over a function, for tests: it gets each request (recorded in
 * `calls`, without a binary body) and answers. JSON answers are encoded for it.
 */
export const webInMemory = (answer: (request: WebRequest, call: number) => WebFake, calls: Array<WebCall> = []) =>
  Layer.succeed(Web, {
    send: (request) =>
      Effect.suspend(() => {
        const answered = answer(request, calls.length);
        calls.push({
          method: request.method,
          url: request.url,
          headers: { ...request.headers },
          ...(request.body === undefined
            ? {}
            : { body: typeof request.body === "string" ? request.body : request.body.length }),
        });
        if (answered instanceof WebFailed) return Effect.fail(answered);
        const text = answered.json !== undefined ? JSON.stringify(answered.json) : (answered.text ?? "");
        return Effect.succeed({
          status: answered.status ?? 200,
          headers: Object.fromEntries(
            Object.entries(answered.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
          ),
          body: new TextEncoder().encode(text),
        });
      }),
  });

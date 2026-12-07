import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "@effect/platform";
import { Data, Effect, Layer, Option } from "effect";
import { excerptOf, redactBody, redactText, withheldNames } from "./redact.ts";

/**
 * What the transport reports about one exchange, already redacted. No event
 * carries a header: that is where the credential travels.
 */
export type TraceEvent =
  | { readonly kind: "request"; readonly method: string; readonly url: string }
  | { readonly kind: "request-body"; readonly body: unknown }
  | {
      readonly kind: "request-body-skipped";
      readonly contentType: string;
      readonly bytes: number | undefined;
    }
  | {
      readonly kind: "response";
      readonly status: number;
      readonly statusText: string;
    }
  | { readonly kind: "response-body"; readonly body: unknown }
  | {
      readonly kind: "response-text";
      readonly contentType: string;
      readonly preview: string;
    }
  | { readonly kind: "response-body-skipped"; readonly contentType: string }
  /** A body of a request made under `untracedBodies`: it was not read, so nothing of it is known, its type included. */
  | {
      readonly kind: "body-not-shown";
      readonly side: "request" | "response";
    };

export interface BunnyHttpClientOptions {
  readonly userAgent: string;
  /** Called for each request and response, in order. Absent, nothing is read twice. */
  readonly trace?: (event: TraceEvent) => void;
  /**
   * Property names whose values are left out of traced bodies besides the
   * secret-named ones, by whole name without regard to case. For what is no
   * credential and still does not belong in a log.
   */
  readonly withhold?: ReadonlyArray<string>;
  /** The `fetch` to send through. Defaults to the global one; a test passes a handler. */
  readonly fetch?: (request: Request) => Promise<Response>;
}

/**
 * Left as the cause of the decode failure when a body that should have been
 * JSON is not. The generated clients rebuild that failure around an empty
 * response, so this is the only place the body can still be read.
 */
export class GarbledBody extends Data.TaggedClass("GarbledBody")<{
  readonly contentType: string;
  readonly excerpt: string;
}> {}

export const isGarbledBody = (value: unknown): value is GarbledBody =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === "GarbledBody";

const PREVIEW_LENGTH = 500;

const looksLikeJson = (contentType: string): boolean => {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("application/json") ||
    lower.includes("+json") ||
    lower.includes("text/json")
  );
};

const looksLikeText = (contentType: string): boolean =>
  contentType === "" || contentType.toLowerCase().startsWith("text/");

const textOfBody = (body: unknown): string | undefined => {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return undefined;
};

const sizeOfBody = (body: unknown): number | undefined => {
  if (typeof body === "string") return new TextEncoder().encode(body).length;
  if (body instanceof Uint8Array) return body.byteLength;
  return undefined;
};

const traceRequest = (
  trace: (event: TraceEvent) => void,
  withheld: ReadonlySet<string>,
  url: string,
  init: RequestInit,
): void => {
  trace({
    kind: "request",
    method: init.method ?? "GET",
    url: redactText(url),
  });
  if (init.body === undefined || init.body === null) return;
  const contentType = new Headers(init.headers).get("content-type") ?? "";
  const text = looksLikeJson(contentType) ? textOfBody(init.body) : undefined;
  if (text !== undefined) {
    try {
      trace({
        kind: "request-body",
        body: redactBody(JSON.parse(text), 0, withheld),
      });
    } catch {
      // A body announced as JSON that is not: nothing safe to print.
    }
    return;
  }
  trace({
    kind: "request-body-skipped",
    contentType,
    bytes: sizeOfBody(init.body),
  });
};

const traceResponse = async (
  trace: (event: TraceEvent) => void,
  withheld: ReadonlySet<string>,
  response: Response,
): Promise<void> => {
  trace({
    kind: "response",
    status: response.status,
    statusText: response.statusText,
  });
  const contentType = response.headers.get("content-type") ?? "";
  if (!looksLikeJson(contentType) && !looksLikeText(contentType)) {
    trace({ kind: "response-body-skipped", contentType });
    return;
  }
  const text = await response.clone().text();
  if (looksLikeJson(contentType)) {
    try {
      trace({
        kind: "response-body",
        body: redactBody(JSON.parse(text), 0, withheld),
      });
    } catch {
      // Reported to the caller as a garbled answer, with its own excerpt.
    }
    return;
  }
  const cut =
    text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH)}…` : text;
  trace({
    kind: "response-text",
    contentType,
    preview: redactText(cut, withheld),
  });
};

/**
 * The key of the mark `untracedBodies` leaves on the platform's per-request
 * options. A symbol private to this module: no other module can set the
 * mark or read it, and a symbol key is never a request header.
 */
const UNTRACED = Symbol("untracedBodies");

const isUntraced = (init: RequestInit): boolean =>
  Reflect.get(init, UNTRACED) === true;

/**
 * Run `effect` with the bodies of its requests and of their answers left
 * out of the trace: for an exchange whose answer holds what no redaction by
 * name can be trusted with, such as a whole zone. The trace keeps the
 * request line and the status line, and says `body-not-shown` for each side
 * that has a body. **Neither body is cloned or read for the trace**, so an
 * answer that never ends is bounded by whoever reads it, not by the trace.
 *
 * The mark travels as the platform's per-request `FetchHttpClient.RequestInit`
 * service, added to whatever options the fiber already has, and reaches
 * `fetchThrough` in `init`. It holds for the requests `effect` sends and
 * for no other: a request sent beside it or after it is traced whole.
 *
 * It covers the trace alone. A failure made from such an answer still
 * quotes it: `withoutAnswerBodies` is applied to the same operation.
 */
export const untracedBodies = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.flatMap(Effect.serviceOption(FetchHttpClient.RequestInit), (already) =>
    Effect.provideService(
      effect,
      FetchHttpClient.RequestInit,
      Object.assign({}, Option.getOrUndefined(already), { [UNTRACED]: true }),
    ),
  );

/** The trace of a marked exchange's request: its line, and that it has a body. The body is not looked at. */
const traceUntracedRequest = (
  trace: (event: TraceEvent) => void,
  request: Request,
  body: RequestInit["body"],
): void => {
  trace({
    kind: "request",
    method: request.method,
    url: redactText(request.url),
  });
  if (body !== undefined && body !== null) {
    trace({ kind: "body-not-shown", side: "request" });
  }
};

/**
 * The trace of a marked exchange's answer: its status line, and that it has
 * a body. Whether it has one is read from what arrived without reading it:
 * no body at all (a 204), or a `Content-Length` of 0, is no body; anything
 * else is one, an empty chunked answer included.
 */
const traceUntracedResponse = (
  trace: (event: TraceEvent) => void,
  response: Response,
): void => {
  trace({
    kind: "response",
    status: response.status,
    statusText: response.statusText,
  });
  if (
    response.body !== null &&
    response.headers.get("content-length") !== "0"
  ) {
    trace({ kind: "body-not-shown", side: "response" });
  }
};

const fetchThrough =
  (
    send: (request: Request) => Promise<Response>,
    trace: ((event: TraceEvent) => void) | undefined,
    withheld: ReadonlySet<string>,
  ) =>
  async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const request =
      input instanceof Request
        ? new Request(input, init)
        : new Request(String(input), init);
    // Under `untracedBodies` the two bodies are neither cloned nor read here.
    const untraced = isUntraced(init);
    // Traced from the request as built, so a `Request` given whole is traced with its own method and headers.
    if (trace) {
      if (untraced) traceUntracedRequest(trace, request, init.body);
      else {
        traceRequest(trace, withheld, request.url, {
          method: request.method,
          headers: request.headers,
          body: init.body,
        });
      }
    }
    const response = await send(request);
    if (trace) {
      if (untraced) traceUntracedResponse(trace, response);
      else await traceResponse(trace, withheld, response);
    }
    return response;
  };

/**
 * The same response, whose `json` fails with a `GarbledBody` cause holding
 * the start of the text when the text is not JSON.
 */
const keepingGarbledBody =
  (withheld: ReadonlySet<string>) =>
  (
    response: HttpClientResponse.HttpClientResponse,
  ): HttpClientResponse.HttpClientResponse =>
    Object.create(response, {
      json: {
        get: (): Effect.Effect<unknown, HttpClientError.ResponseError> =>
          Effect.flatMap(response.text, (text) =>
            Effect.try({
              try: (): unknown => (text === "" ? null : JSON.parse(text)),
              catch: () =>
                new HttpClientError.ResponseError({
                  request: response.request,
                  response,
                  reason: "Decode",
                  cause: new GarbledBody({
                    contentType: response.headers["content-type"] ?? "",
                    excerpt: excerptOf(text, withheld),
                  }),
                }),
            }),
          ),
      },
    });

/**
 * The one `HttpClient` every Bunny client is given. It sends the user
 * agent it is given, reports each exchange to `trace` after redacting it,
 * and keeps the start of an answer that should have been JSON and is not.
 *
 * It adds no header of its own beyond the user agent: the platform's client
 * would send `traceparent` and `b3` with every request, and that is off.
 *
 * Each call builds a copy of the platform's fetch client for itself
 * (`Layer.fresh`). The platform's `FetchHttpClient.layer` is one value, which
 * a layer build makes once, with the fetch function of whoever asks first:
 * without the copy, two transports merged in one build would both send
 * through the first one's fetch, trace and withheld names. What remains: a
 * `FetchHttpClient.layer` written bare beside a transport is still that one
 * shared value, so two of those in one build are one client. The transport
 * itself keeps its own beside them.
 */
export const bunnyHttpClient = (
  options: BunnyHttpClientOptions,
): Layer.Layer<HttpClient.HttpClient> => {
  const send =
    options.fetch ?? ((request: Request) => globalThis.fetch(request));
  const withheld = withheldNames(options.withhold);
  const client = Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (http) =>
      http.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.setHeader("user-agent", options.userAgent),
        ),
        HttpClient.transformResponse(Effect.map(keepingGarbledBody(withheld))),
        HttpClient.withTracerPropagation(false),
      ),
    ),
  );
  return client.pipe(
    Layer.provide(Layer.fresh(FetchHttpClient.layer)),
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        // `typeof fetch` also asks for `preconnect`, which the platform's client never calls.
        Object.assign(fetchThrough(send, options.trace, withheld), {
          preconnect: () => {},
        }),
      ),
    ),
  );
};

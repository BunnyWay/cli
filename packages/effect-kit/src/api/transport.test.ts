import { describe, expect } from "bun:test";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
} from "@effect/platform";
import { Chunk, Context, Effect, Either, Layer, Stream } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import {
  type FakeApi,
  type FakeApiMount,
  fakeApi,
} from "../testing/fake-api.ts";
import {
  bunnyHttpClient,
  isGarbledBody,
  type TraceEvent,
  untracedBodies,
} from "./transport.ts";

const CANARY = "canary-deployment-key-5f1c";

interface Seen {
  method: string;
  path: string;
  userAgent: string | null;
  body: string;
}

const scenario = (reply: () => Response) => {
  const seen: Seen[] = [];
  const events: TraceEvent[] = [];
  const api = fakeApi(
    async (request) => {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        userAgent: request.headers.get("user-agent"),
        body: await request.text(),
      });
      return reply();
    },
    { userAgent: "probe/1.2.3", trace: (event) => events.push(event) },
  );
  return { api, seen, events };
};

const MOUNTS = ["in memory", "over a loopback socket"] as const;

const mountOf = (api: FakeApi, name: (typeof MOUNTS)[number]) =>
  name === "in memory" ? api.inMemory : api.served;

const post = (mount: FakeApiMount, path: string, body: unknown) =>
  Effect.flatMap(HttpClient.HttpClient, (http) =>
    http.execute(
      HttpClientRequest.post(`${mount.baseUrl}${path}`).pipe(
        HttpClientRequest.setHeader("AccessKey", "canary-api-key-91ab"),
        HttpClientRequest.bodyUnsafeJson(body),
      ),
    ),
  ).pipe(Effect.provide(mount.http));

describe("bunnyHttpClient", () => {
  for (const name of MOUNTS) {
    effectTest(
      `${name}: the handler reads the body, and the host is named in the user agent`,
      () =>
        Effect.gen(function* () {
          const { api, seen } = scenario(() => Response.json({ Id: 7 }));
          const mount = yield* mountOf(api, name);
          const response = yield* post(mount, "/thing?a=1", { Name: "x" });
          expect(yield* response.json).toEqual({ Id: 7 });
          expect(seen).toEqual([
            {
              method: "POST",
              path: "/thing?a=1",
              userAgent: "probe/1.2.3",
              body: '{"Name":"x"}',
            },
          ]);
        }),
    );

    effectTest(
      `${name}: an exchange is traced in order, redacted, without a header`,
      () =>
        Effect.gen(function* () {
          const { api, events } = scenario(() =>
            Response.json(
              {
                Id: 7,
                DeploymentKey: CANARY,
                Certificate: "-----BEGIN X-----",
              },
              { status: 201, statusText: "Created" },
            ),
          );
          const mount = yield* mountOf(api, name);
          yield* post(mount, "/thing?token=abc", {
            Secret: "s3cr3t",
            Name: "n",
          });
          expect(events).toEqual([
            {
              kind: "request",
              method: "POST",
              url: `${mount.baseUrl}/thing?[redacted]`,
            },
            { kind: "request-body", body: { Secret: "[redacted]", Name: "n" } },
            { kind: "response", status: 201, statusText: "Created" },
            {
              kind: "response-body",
              body: {
                Id: 7,
                DeploymentKey: "[redacted]",
                Certificate: "[redacted]",
              },
            },
          ]);
          expect(JSON.stringify(events)).not.toContain("canary");
        }),
    );

    effectTest(
      `${name}: a body that is not JSON fails json with its start, redacted, as the cause`,
      () =>
        Effect.gen(function* () {
          const page = `<html>\n  <body>Blocked ${"x".repeat(300)}</body></html>`;
          const { api } = scenario(
            () =>
              new Response(page, {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
          );
          const mount = yield* mountOf(api, name);
          const response = yield* post(mount, "/thing", {});
          const failure = yield* Effect.flip(response.json);
          expect(failure._tag).toBe("ResponseError");
          expect(failure.reason).toBe("Decode");
          expect(failure.response.status).toBe(200);
          if (!isGarbledBody(failure.cause)) throw new Error("no GarbledBody");
          expect(failure.cause.contentType).toBe("text/html");
          expect(
            failure.cause.excerpt.startsWith("<html> <body>Blocked xxx"),
          ).toBe(true);
          expect(failure.cause.excerpt.endsWith("x…")).toBe(true);
          // 200 characters of the body, its line break and indent folded to one space, and the ellipsis.
          expect(failure.cause.excerpt.length).toBe(199);
        }),
    );

    effectTest(`${name}: truncated JSON keeps no secret in its excerpt`, () =>
      Effect.gen(function* () {
        const { api } = scenario(
          () =>
            new Response(`{"Id":7,"DeploymentKey":"${CANARY}","Name":"n`, {
              headers: { "content-type": "application/json" },
            }),
        );
        const mount = yield* mountOf(api, name);
        const response = yield* post(mount, "/thing", {});
        const failure = yield* Effect.flip(response.json);
        if (!isGarbledBody(failure.cause)) throw new Error("no GarbledBody");
        expect(failure.cause.excerpt).toBe(
          '{"Id":7,"DeploymentKey":"[redacted]","Name":"n',
        );
      }),
    );

    effectTest(
      `${name}: the request carries the user agent and no tracing header`,
      () =>
        Effect.gen(function* () {
          const names: string[][] = [];
          const api = fakeApi((request) => {
            names.push([...request.headers.keys()].sort());
            return Response.json({});
          });
          const mount = yield* mountOf(api, name);
          yield* post(mount, "/thing", {});
          expect(names).toHaveLength(1);
          expect(names[0]).toContain("user-agent");
          expect(names[0]).toContain("accesskey");
          expect(names[0]).not.toContain("traceparent");
          expect(names[0]).not.toContain("b3");
        }),
    );

    effectTest(
      `${name}: a binary answer is not read for the trace, and a text one is previewed, capped and redacted`,
      () =>
        Effect.gen(function* () {
          const binary = scenario(
            () =>
              new Response(new Uint8Array([0, 1, 2, 3]), {
                headers: { "content-type": "application/octet-stream" },
              }),
          );
          yield* post(yield* mountOf(binary.api, name), "/thing", {});
          expect(binary.events.at(-1)).toEqual({
            kind: "response-body-skipped",
            contentType: "application/octet-stream",
          });

          const page = `see https://user:pw@example.test/a?token=${CANARY} ${"x".repeat(600)}`;
          const text = scenario(
            () =>
              new Response(page, { headers: { "content-type": "text/plain" } }),
          );
          yield* post(yield* mountOf(text.api, name), "/thing", {});
          const last = text.events.at(-1);
          if (last?.kind !== "response-text")
            throw new Error("no text preview");
          expect(last.contentType).toBe("text/plain");
          expect(
            last.preview.startsWith(
              "see https://[redacted]@example.test/a?[redacted] xxx",
            ),
          ).toBe(true);
          expect(last.preview.endsWith("x…")).toBe(true);
          expect(last.preview).not.toContain("canary");
        }),
    );

    effectTest(
      `${name}: a request body that is not JSON is reported by its type and size, never read`,
      () =>
        Effect.gen(function* () {
          const { api, events } = scenario(() => Response.json({}));
          const mount = yield* mountOf(api, name);
          yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
            http.execute(
              HttpClientRequest.put(`${mount.baseUrl}/code`).pipe(
                HttpClientRequest.bodyUint8Array(
                  new TextEncoder().encode(`secret=${CANARY}`),
                  "application/octet-stream",
                ),
              ),
            ),
          ).pipe(Effect.provide(mount.http));
          expect(events[1]).toEqual({
            kind: "request-body-skipped",
            contentType: "application/octet-stream",
            bytes: 33,
          });
          expect(JSON.stringify(events)).not.toContain("canary");
        }),
    );

    effectTest(
      `${name}: an empty body reads as null, as the platform's client does`,
      () =>
        Effect.gen(function* () {
          const { api, events } = scenario(
            () => new Response(null, { status: 204 }),
          );
          const mount = yield* mountOf(api, name);
          const response = yield* post(mount, "/thing", {});
          expect(response.status).toBe(204);
          expect(yield* response.json).toBeNull();
          expect(events.at(-1)).toEqual({
            kind: "response-text",
            contentType: "",
            preview: "",
          });
        }),
    );
  }

  effectTest(
    "without a trace hook nothing is reported and the exchange still works",
    () =>
      Effect.gen(function* () {
        const api = fakeApi(() => Response.json({ ok: true }));
        const mount = yield* api.inMemory;
        const response = yield* post(mount, "/thing", {});
        expect(yield* response.json).toEqual({ ok: true });
      }),
  );

  effectTest(
    "a property the host withholds is left out of traced bodies, request and response, whatever its case and depth; without the option it is printed",
    () =>
      Effect.gen(function* () {
        const exchange = (withhold?: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const events: TraceEvent[] = [];
            const mount = {
              baseUrl: "http://fake-api.test",
              http: bunnyHttpClient({
                userAgent: "probe/1.2.3",
                trace: (event) => events.push(event),
                ...(withhold === undefined ? {} : { withhold }),
                fetch: async () =>
                  Response.json({
                    Items: [
                      { Id: 1, Code: "SOURCE-in-an-answer", Note: "kept" },
                    ],
                    code: "SOURCE-in-lower-case",
                    Codec: "kept too",
                  }),
              }),
            };
            yield* post(mount, "/thing", { Code: "SOURCE-in-a-request" });
            return JSON.stringify(events);
          });
        const withheld = yield* exchange(["Code"]);
        expect(withheld).not.toContain("SOURCE-");
        expect(withheld).toContain("kept too");
        expect(withheld).toContain('"Note":"kept"');
        // The control: the same exchange with nothing withheld prints all three.
        const printed = yield* exchange();
        expect(printed.split("SOURCE-").length - 1).toBe(3);
      }),
  );

  effectTest(
    "what the host withholds is left out of JSON sent as text and of the excerpt of a garbled answer; a plain-text line under the same word is kept",
    () =>
      Effect.gen(function* () {
        const exchange = (
          reply: () => Response,
          withhold: ReadonlyArray<string> | undefined,
        ) =>
          Effect.gen(function* () {
            const events: TraceEvent[] = [];
            const mount = {
              baseUrl: "http://fake-api.test",
              http: bunnyHttpClient({
                userAgent: "probe/1.2.3",
                trace: (event) => events.push(event),
                ...(withhold === undefined ? {} : { withhold }),
                fetch: async () => reply(),
              }),
            };
            const response = yield* post(mount, "/thing", {});
            const read = yield* Effect.either(response.json);
            // What was traced, and the failure of a body that does not parse; a body that parses is the caller's own.
            return `${JSON.stringify(events)}${
              Either.isLeft(read) ? Bun.inspect(read.left, { depth: 8 }) : ""
            }`;
          });
        const asText = () =>
          new Response('{"Code":"SOURCE-as-text","Note":"kept"}', {
            headers: { "content-type": "text/plain" },
          });
        const cutShort = () =>
          new Response('{"Code":"SOURCE-cut-short","Note":"kept","Na', {
            headers: { "content-type": "application/json" },
          });
        const proxyPage = () =>
          new Response("<title>Error code: 502</title>", {
            headers: { "content-type": "text/html" },
          });
        for (const reply of [asText, cutShort]) {
          const withheld = yield* exchange(reply, ["Code"]);
          expect(withheld).not.toContain("SOURCE-");
          expect(withheld).toContain("kept");
          // The control: with nothing withheld the same answer prints it.
          expect(yield* exchange(reply, undefined)).toContain("SOURCE-");
        }
        expect(yield* exchange(proxyPage, ["Code"])).toContain(
          "Error code: 502",
        );
      }),
  );
});

describe("bunnyHttpClient, several in one layer build", () => {
  // Each transport's client is kept under a tag of its own, so one build holds both.
  class First extends Context.Tag("test/transport/First")<
    First,
    HttpClient.HttpClient
  >() {}
  class Second extends Context.Tag("test/transport/Second")<
    Second,
    HttpClient.HttpClient
  >() {}

  // Never sent: every client here is given a stand-in fetch. A loopback
  // address all the same, so a request that escaped one would stay local.
  const BASE = "http://127.0.0.1:9";

  interface Side {
    readonly calls: string[];
    readonly events: TraceEvent[];
    readonly fetch: (request: Request) => Promise<Response>;
  }

  const side = (): Side => {
    const calls: string[] = [];
    return {
      calls,
      events: [],
      fetch: async (request) => {
        calls.push(
          `${new URL(request.url).pathname} ${request.headers.get("user-agent")}`,
        );
        return Response.json({ Code: "CANARY-code", Name: "n" });
      },
    };
  };

  const transportOf = (
    its: Side,
    userAgent: string,
    withhold?: ReadonlyArray<string>,
  ) =>
    bunnyHttpClient({
      userAgent,
      trace: (event) => its.events.push(event),
      ...(withhold === undefined ? {} : { withhold }),
      fetch: its.fetch,
    });

  const get = (http: HttpClient.HttpClient, path: string) =>
    Effect.scoped(
      Effect.flatMap(
        http.execute(HttpClientRequest.get(`${BASE}${path}`)),
        (response) => response.json,
      ),
    );

  const askBoth = Effect.gen(function* () {
    yield* get(yield* First, "/through-first");
    yield* get(yield* Second, "/through-second");
  });

  const ORDERS = ["the first merged first", "the second merged first"] as const;

  for (const order of ORDERS) {
    effectTest(
      `two transports merged in one build, ${order}: each request reaches its own fetch, is traced by its own callback, and what one withholds is hidden in its trace and shown in the other's`,
      () =>
        Effect.gen(function* () {
          const a = side();
          const b = side();
          const first = Layer.effect(First, HttpClient.HttpClient).pipe(
            Layer.provide(transportOf(a, "ua-A", ["Code"])),
          );
          const second = Layer.effect(Second, HttpClient.HttpClient).pipe(
            Layer.provide(transportOf(b, "ua-B")),
          );
          yield* askBoth.pipe(
            Effect.provide(
              order === "the first merged first"
                ? Layer.mergeAll(first, second)
                : Layer.mergeAll(second, first),
            ),
          );
          expect(a.calls).toEqual(["/through-first ua-A"]);
          expect(b.calls).toEqual(["/through-second ua-B"]);
          const body = { kind: "response-body" } as const;
          expect(a.events).toEqual([
            {
              kind: "request",
              method: "GET",
              url: `${BASE}/through-first`,
            },
            { kind: "response", status: 200, statusText: "" },
            { ...body, body: { Code: "[redacted]", Name: "n" } },
          ]);
          // The control: the same answer through the transport that withholds nothing is printed whole.
          expect(b.events).toEqual([
            {
              kind: "request",
              method: "GET",
              url: `${BASE}/through-second`,
            },
            { kind: "response", status: 200, statusText: "" },
            { ...body, body: { Code: "CANARY-code", Name: "n" } },
          ]);
        }),
    );
  }

  // The limit that remains. `bunnyHttpClient` builds a copy of the platform's
  // layer for itself; a `FetchHttpClient.layer` written bare is still the
  // platform's one value, built once per build whoever provides it.
  for (const order of ORDERS) {
    effectTest(
      `the limit that remains, ${order}: two bare FetchHttpClient.layer in one build are one client, sending through the fetch of whichever is built first, while a transport beside them keeps its own`,
      () =>
        Effect.gen(function* () {
          class Third extends Context.Tag("test/transport/Third")<
            Third,
            HttpClient.HttpClient
          >() {}
          const a = side();
          const b = side();
          const ours = side();
          const bare = (its: Side) =>
            FetchHttpClient.layer.pipe(
              Layer.provide(
                Layer.succeed(
                  FetchHttpClient.Fetch,
                  // `typeof fetch` also asks for `preconnect`, which the platform's client never calls.
                  Object.assign(
                    (input: string | URL | Request, init?: RequestInit) =>
                      its.fetch(
                        input instanceof Request
                          ? new Request(input, init)
                          : new Request(String(input), init),
                      ),
                    { preconnect: () => {} },
                  ),
                ),
              ),
            );
          const first = Layer.effect(First, HttpClient.HttpClient).pipe(
            Layer.provide(bare(a)),
          );
          const second = Layer.effect(Second, HttpClient.HttpClient).pipe(
            Layer.provide(bare(b)),
          );
          const third = Layer.effect(Third, HttpClient.HttpClient).pipe(
            Layer.provide(transportOf(ours, "ua-ours")),
          );
          yield* Effect.gen(function* () {
            yield* askBoth;
            yield* get(yield* Third, "/through-third");
          }).pipe(
            Effect.provide(
              order === "the first merged first"
                ? Layer.mergeAll(first, second, third)
                : Layer.mergeAll(third, second, first),
            ),
          );
          const [winner, loser] =
            order === "the first merged first" ? [a, b] : [b, a];
          expect(winner.calls.map((call) => call.split(" ")[0])).toEqual([
            "/through-first",
            "/through-second",
          ]);
          expect(loser.calls).toEqual([]);
          expect(ours.calls).toEqual(["/through-third ua-ours"]);
        }),
    );
  }
});

describe("untracedBodies", () => {
  const MARKED = "canary-in-a-marked-body-3e9d";
  const PLAIN = "plain-body-that-is-traced-a41c";

  /** A handler that answers with what it was sent, so that one word is in both bodies of an exchange. */
  const echoing = () => {
    const headers: string[][] = [];
    const events: TraceEvent[] = [];
    const api = fakeApi(
      async (request) => {
        headers.push([...request.headers.keys()].sort());
        return new Response(await request.text(), {
          // Named, since a response made in memory has no status text of its own.
          statusText: "OK",
          headers: { "content-type": "application/json" },
        });
      },
      { trace: (event) => events.push(event) },
    );
    return { api, headers, events };
  };

  for (const name of MOUNTS) {
    effectTest(
      `${name}: the mark is no request header: the same header names arrive with it and without it`,
      () =>
        Effect.gen(function* () {
          const { api, headers } = echoing();
          const mount = yield* mountOf(api, name);
          yield* post(mount, "/thing", { Name: PLAIN });
          yield* untracedBodies(post(mount, "/thing", { Name: MARKED }));
          expect(headers).toHaveLength(2);
          expect(headers[1]).toEqual(headers[0] ?? []);
          expect([headers[0]?.length, headers[1]?.length]).toEqual([
            headers[0]?.length,
            headers[0]?.length,
          ]);
          expect(headers[0]).toContain("accesskey");
        }),
    );

    effectTest(
      `${name}: a marked exchange is traced as its two lines and "body-not-shown" for each side; the control prints both bodies`,
      () =>
        Effect.gen(function* () {
          const control = echoing();
          const controlMount = yield* mountOf(control.api, name);
          yield* post(controlMount, "/thing", { Name: MARKED });
          expect(control.events).toEqual([
            {
              kind: "request",
              method: "POST",
              url: `${controlMount.baseUrl}/thing`,
            },
            { kind: "request-body", body: { Name: MARKED } },
            { kind: "response", status: 200, statusText: "OK" },
            { kind: "response-body", body: { Name: MARKED } },
          ]);
          expect(JSON.stringify(control.events).split(MARKED).length - 1).toBe(
            2,
          );

          const marked = echoing();
          const mount = yield* mountOf(marked.api, name);
          const response = yield* untracedBodies(
            post(mount, "/thing", { Name: MARKED }),
          );
          expect(marked.events).toEqual([
            { kind: "request", method: "POST", url: `${mount.baseUrl}/thing` },
            { kind: "body-not-shown", side: "request" },
            { kind: "response", status: 200, statusText: "OK" },
            { kind: "body-not-shown", side: "response" },
          ]);
          expect(JSON.stringify(marked.events).split(MARKED).length - 1).toBe(
            0,
          );
          // The caller still reads the answer, whole.
          expect(yield* response.json).toEqual({ Name: MARKED });
        }),
    );

    effectTest(
      `${name}: a side with no body gets no line: a request without one, an answer of 204 and one of length 0`,
      () =>
        Effect.gen(function* () {
          const events: TraceEvent[] = [];
          const api = fakeApi(
            (request) =>
              new URL(request.url).pathname === "/gone"
                ? new Response(null, { status: 204, statusText: "No Content" })
                : new Response(null, {
                    status: 201,
                    statusText: "Created",
                    headers: { "content-length": "0" },
                  }),
            { trace: (event) => events.push(event) },
          );
          const mount = yield* mountOf(api, name);
          const get = (path: string) =>
            Effect.flatMap(HttpClient.HttpClient, (http) =>
              http.execute(HttpClientRequest.get(`${mount.baseUrl}${path}`)),
            ).pipe(Effect.provide(mount.http));
          yield* untracedBodies(get("/gone"));
          yield* untracedBodies(get("/made"));
          expect(events).toEqual([
            { kind: "request", method: "GET", url: `${mount.baseUrl}/gone` },
            { kind: "response", status: 204, statusText: "No Content" },
            { kind: "request", method: "GET", url: `${mount.baseUrl}/made` },
            { kind: "response", status: 201, statusText: "Created" },
          ]);
        }),
    );

    effectTest(
      `${name}: the URL of a marked request is redacted as any other`,
      () =>
        Effect.gen(function* () {
          const { api, events } = echoing();
          const mount = yield* mountOf(api, name);
          yield* untracedBodies(post(mount, "/thing?token=abc", {}));
          expect(events[0]).toEqual({
            kind: "request",
            method: "POST",
            url: `${mount.baseUrl}/thing?[redacted]`,
          });
        }),
    );

    effectTest(
      `${name}: an answer that never ends is not read by the trace of a marked request; the control's trace reads all the listener sends`,
      () =>
        Effect.gen(function* () {
          const chunk = new Uint8Array(64 * 1024).fill(120);
          // Bounded on the listener's side, so that a trace that reads ends on the count below and not on a timeout.
          const most = 8 * 1024 * 1024;
          const endless = () => {
            const state: { sent: number; events: TraceEvent[] } = {
              sent: 0,
              events: [],
            };
            const api = fakeApi(
              () =>
                new Response(
                  new ReadableStream<Uint8Array>({
                    pull: (controller) => {
                      if (state.sent >= most) {
                        controller.close();
                        return;
                      }
                      state.sent += chunk.length;
                      controller.enqueue(chunk);
                    },
                  }),
                  {
                    statusText: "OK",
                    headers: { "content-type": "text/plain" },
                  },
                ),
              { trace: (event) => state.events.push(event) },
            );
            return { api, state };
          };

          const marked = endless();
          const mount = yield* mountOf(marked.api, name);
          const response = yield* untracedBodies(post(mount, "/thing", {}));
          // The exchange came back while the body was still being sent: the trace waited for none of it.
          expect(marked.state.events).toEqual([
            { kind: "request", method: "POST", url: `${mount.baseUrl}/thing` },
            { kind: "body-not-shown", side: "request" },
            { kind: "response", status: 200, statusText: "OK" },
            { kind: "body-not-shown", side: "response" },
          ]);
          expect(marked.state.sent).toBeLessThan(most / 2);
          // And the body handed back is unread: its first chunk is still there for the caller.
          const first = yield* response.stream.pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          expect(Chunk.toReadonlyArray(first)[0]?.[0]).toBe(120);
          expect(marked.state.sent).toBeLessThan(most / 2);

          // The control: the same answer unmarked is read to its end by the trace before the exchange comes back.
          const control = endless();
          yield* post(yield* mountOf(control.api, name), "/thing", {});
          expect(control.state.sent).toBe(most);
          expect(control.state.events.at(-1)?.kind).toBe("response-text");
        }),
      30_000,
    );

    effectTest(
      `${name}: the mark ends with its effect: the requests before it and after it are traced whole`,
      () =>
        Effect.gen(function* () {
          const { api, events } = echoing();
          const mount = yield* mountOf(api, name);
          yield* post(mount, "/before", { Name: PLAIN });
          yield* untracedBodies(post(mount, "/during", { Name: MARKED }));
          yield* post(mount, "/after", { Name: PLAIN });
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "request-body",
            "response",
            "response-body",
            "request",
            "body-not-shown",
            "response",
            "body-not-shown",
            "request",
            "request-body",
            "response",
            "response-body",
          ]);
          expect(JSON.stringify(events)).not.toContain(MARKED);
        }),
    );

    effectTest(
      `${name}: the mark does not reach a request that is in flight beside it`,
      () =>
        Effect.gen(function* () {
          const events: TraceEvent[] = [];
          let arrived = 0;
          let release: () => void = () => {};
          const both = new Promise<void>((resolve) => {
            release = resolve;
          });
          // No answer until both requests have arrived: the two exchanges overlap.
          const api = fakeApi(
            async (request) => {
              const text = await request.text();
              arrived += 1;
              if (arrived === 2) release();
              await both;
              return new Response(text, {
                headers: { "content-type": "application/json" },
              });
            },
            { trace: (event) => events.push(event) },
          );
          const mount = yield* mountOf(api, name);
          yield* Effect.all(
            [
              untracedBodies(post(mount, "/marked", { Name: MARKED })),
              post(mount, "/plain", { Name: PLAIN }),
            ],
            { concurrency: "unbounded" },
          );
          expect(arrived).toBe(2);
          const kinds = events.map((event) => event.kind).sort();
          expect(kinds).toEqual([
            "body-not-shown",
            "body-not-shown",
            "request",
            "request",
            "request-body",
            "response",
            "response",
            "response-body",
          ]);
          const printed = JSON.stringify(events);
          expect(printed.split(PLAIN).length - 1).toBe(2);
          expect(printed.split(MARKED).length - 1).toBe(0);
        }),
    );

    effectTest(
      `${name}: the mark is added to the request options already in context, which still apply`,
      () =>
        Effect.gen(function* () {
          const { api, headers, events } = echoing();
          const mount = yield* mountOf(api, name);
          const withOption = Effect.provideService(
            FetchHttpClient.RequestInit,
            { headers: { "x-probe": "1" } },
          );
          // The control: the option alone sends its header and the bodies are traced.
          yield* post(mount, "/thing", { Name: PLAIN }).pipe(withOption);
          expect(headers[0]).toContain("x-probe");
          expect(events.map((event) => event.kind)).toContain("request-body");
          events.length = 0;
          // Marked inside the option: the header is still sent, and the bodies are not shown.
          yield* untracedBodies(post(mount, "/thing", { Name: MARKED })).pipe(
            withOption,
          );
          expect(headers[1]).toEqual(headers[0] ?? []);
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "body-not-shown",
            "response",
            "body-not-shown",
          ]);
          events.length = 0;
          // The option provided inside the mark replaces it: that is the platform's rule for a service, and the mark is gone.
          yield* untracedBodies(
            post(mount, "/thing", { Name: PLAIN }).pipe(withOption),
          );
          expect(events.map((event) => event.kind)).toContain("request-body");
        }),
    );
  }

  effectTest(
    "without a trace hook a marked exchange works and nothing is reported",
    () =>
      Effect.gen(function* () {
        const api = fakeApi(() => Response.json({ ok: true }));
        const mount = yield* api.inMemory;
        const response = yield* untracedBodies(post(mount, "/thing", {}));
        expect(yield* response.json).toEqual({ ok: true });
      }),
  );
});

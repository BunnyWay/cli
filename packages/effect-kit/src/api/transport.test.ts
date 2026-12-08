import { describe, expect } from "bun:test";
import { HttpClient, HttpClientRequest } from "@effect/platform";
import { Effect, Either } from "effect";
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

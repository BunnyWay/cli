import { describe, expect } from "bun:test";
import { Effect, Redacted } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import { exampleFake } from "../testing/example-api.ts";
import { ExampleApi } from "../testing/example-client.ts";
import { type FakeApiMount, fakeApi } from "../testing/fake-api.ts";
import { apiClient } from "./client.ts";
import { describeCause } from "./describe.ts";
import type { ApiFailure } from "./failures.ts";
import { withApiFailures } from "./mapper.ts";
import { bunnyHttpClient } from "./transport.ts";

const API_KEY = "canary-api-key-91ab";
const DEPLOYMENT_KEY = "canary-deployment-key-5f1c";
const SECRET = "canary-secret-value-77d0";

const MOUNTS = ["in memory", "over a loopback socket"] as const;

const setup = (mountName: (typeof MOUNTS)[number]) =>
  Effect.gen(function* () {
    const fake = exampleFake({ deploymentKey: DEPLOYMENT_KEY });
    const api = fakeApi(fake.handler);
    const mount: FakeApiMount = yield* mountName === "in memory"
      ? api.inMemory
      : api.served;
    const client = yield* apiClient(
      ExampleApi,
      Effect.succeed({
        credential: Redacted.make(API_KEY),
        baseUrl: mount.baseUrl,
      }),
    ).pipe(Effect.provide(mount.http));
    return { fake, client };
  });

/** A failure as plain data: its tag and every field it carries, nothing inherited from Error. */
const facts = (failure: ApiFailure): Record<string, unknown> => {
  switch (failure._tag) {
    case "ApiRejected":
      return {
        _tag: failure._tag,
        operation: failure.operation,
        status: failure.status,
        message: failure.message,
        ...(failure.field === undefined ? {} : { field: failure.field }),
        ...(failure.validationErrors === undefined
          ? {}
          : { validationErrors: failure.validationErrors }),
      };
    case "ApiGarbled":
      return {
        _tag: failure._tag,
        operation: failure.operation,
        status: failure.status,
        contentType: failure.contentType,
        excerpt: failure.excerpt,
      };
    case "ApiDrift":
      return {
        _tag: failure._tag,
        operation: failure.operation,
        status: failure.status,
      };
    case "ApiInputRejected":
      return {
        _tag: failure._tag,
        operation: failure.operation,
        paths: failure.paths,
      };
    case "ApiUnreachable":
      return {
        _tag: failure._tag,
        operation: failure.operation,
        code: failure.code,
      };
  }
};

const everything = (value: unknown): string =>
  `${JSON.stringify(value)} ${String(value)} ${describeCause(value)}`;

describe("toApiFailure", () => {
  for (const mount of MOUNTS) {
    describe(mount, () => {
      effectTest(
        "a success resolves with the decoded value, and the key travels as AccessKey",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            const result = yield* withApiFailures(
              api.getWidget({ path: { id: 7 } }),
            );
            expect(result.status).toBe(200);
            expect(result.value.Name).toBe("seven");
            expect(result.value.DateCreated).toEqual(
              new Date("2026-01-02T03:04:05Z"),
            );
            expect(fake.seen().map((request) => request.accessKey)).toEqual([
              API_KEY,
            ]);
          }),
      );

      effectTest(
        "a declared error with a body is a rejection carrying the body's message and field",
        () =>
          Effect.gen(function* () {
            const { client } = yield* setup(mount);
            const api = yield* client;
            const failure = yield* Effect.flip(
              withApiFailures(
                api.addWidget({ body: { Name: "seven", Secret: SECRET } }),
              ),
            );
            expect(failure).toMatchObject({
              _tag: "ApiRejected",
              operation: "addWidget",
              status: 400,
              message: "A widget with this name already exists.",
              field: "Name",
            });
            expect(everything(failure)).not.toContain("canary");
          }),
      );

      effectTest(
        "a declared error without a body is a rejection with the default message for its status",
        () =>
          Effect.gen(function* () {
            const { client } = yield* setup(mount);
            const api = yield* client;
            const failure = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 999 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiRejected",
              operation: "getWidget",
              status: 404,
              message: "Not found.",
            });
          }),
      );

      effectTest(
        "an error the spec declares without a body, sent with one of Bunny's bodies, carries that body's message",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() =>
              Response.json(
                { Message: "Widget 7 was archived.", Field: "id" },
                { status: 404 },
              ),
            );
            expect(
              facts(
                yield* Effect.flip(
                  withApiFailures(api.getWidget({ path: { id: 7 } })),
                ),
              ),
            ).toEqual({
              _tag: "ApiRejected",
              operation: "getWidget",
              status: 404,
              message: "Widget 7 was archived.",
              field: "id",
            });
          }),
      );

      effectTest(
        "the same status with a body that is not one of Bunny's keeps the default message, and quotes nothing",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            for (const answer of [
              () => new Response("<html>CANARY page</html>", { status: 404 }),
              () => Response.json({ Reason: "CANARY" }, { status: 404 }),
              () => Response.json({ Message: 42 }, { status: 404 }),
              () => Response.json("CANARY", { status: 404 }),
            ]) {
              fake.answerNext(answer);
              const failure = yield* Effect.flip(
                withApiFailures(api.getWidget({ path: { id: 7 } })),
              );
              expect(facts(failure)).toEqual({
                _tag: "ApiRejected",
                operation: "getWidget",
                status: 404,
                message: "Not found.",
              });
            }
          }),
      );

      effectTest(
        "a success status the spec does not declare is drift, and the write has happened",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() => Response.json({ removed: true }));
            const failure = yield* Effect.flip(
              withApiFailures(api.removeWidget({ path: { id: 7 } })),
            );
            expect(failure).toMatchObject({
              _tag: "ApiDrift",
              operation: "removeWidget",
              status: 200,
            });
            expect(fake.widgets()).toEqual([]);
            expect(describeCause(failure)).toBe(
              'removeWidget: HTTP 200 is not a status the spec declares; body: {"removed":true}',
            );
          }),
      );

      effectTest(
        "a success whose body the schema rejects is drift, and no rendering of it quotes the body",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            // The two shapes that leak: a secret field of the wrong kind, and a body of the wrong shape.
            fake.answerNext(() =>
              Response.json({
                Id: 7,
                Name: "seven",
                DeploymentKey: [DEPLOYMENT_KEY],
                DateCreated: "2026-01-02T03:04:05Z",
              }),
            );
            const wrongKind = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            expect(facts(wrongKind)).toEqual({
              _tag: "ApiDrift",
              operation: "getWidget",
              status: 200,
            });
            if (wrongKind._tag !== "ApiDrift") throw new Error("not drift");
            // Red without the kit's description: the client's own message quotes the key.
            expect(String(wrongKind.cause)).toContain(DEPLOYMENT_KEY);
            expect(describeCause(wrongKind)).not.toContain("canary");
            expect(describeCause(wrongKind)).toBe(
              "getWidget: the HTTP 200 answer does not match the spec: DeploymentKey is not string",
            );

            fake.answerNext(() =>
              Response.json([{ DeploymentKey: DEPLOYMENT_KEY }]),
            );
            const wrongShape = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            if (wrongShape._tag !== "ApiDrift") throw new Error("not drift");
            expect(String(wrongShape.cause)).toContain(DEPLOYMENT_KEY);
            expect(describeCause(wrongShape)).not.toContain("canary");
          }),
      );

      effectTest(
        "a declared error whose body the schema rejects is still a rejection, with the default message",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() =>
              Response.json({ Message: 12, Field: [SECRET] }, { status: 400 }),
            );
            const failure = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiRejected",
              operation: "getWidget",
              status: 400,
              message: "API request failed (400).",
            });
          }),
      );

      effectTest(
        "an error status the spec does not declare, with one of Bunny's bodies, is a rejection with its message",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() =>
              Response.json(
                {
                  ErrorKey: "widget.system",
                  Field: "id",
                  Message: "A system widget cannot be removed.",
                },
                { status: 400 },
              ),
            );
            const failure = yield* Effect.flip(
              withApiFailures(api.removeWidget({ path: { id: 7 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiRejected",
              operation: "removeWidget",
              status: 400,
              message: "A system widget cannot be removed.",
              field: "id",
            });
          }),
      );

      effectTest(
        "an RFC 7807 body gives its detail and its validation errors",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() =>
              Response.json(
                {
                  title: "Validation failed",
                  detail: "One field is invalid.",
                  errors: [
                    { field: "name", message: "is too long" },
                    { message: "no field given" },
                    { field: "ignored, no message" },
                  ],
                },
                { status: 422 },
              ),
            );
            const failure = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiRejected",
              operation: "getWidget",
              status: 422,
              message: "One field is invalid.",
              validationErrors: [
                { field: "name", message: "is too long" },
                { message: "no field given" },
              ],
            });
          }),
      );

      effectTest(
        "an undeclared error status with no usable body gets the default message for its status",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() => new Response("upstream", { status: 502 }));
            expect(
              (yield* Effect.flip(
                withApiFailures(api.getWidget({ path: { id: 7 } })),
              )).message,
            ).toBe("API request failed (502).");
            fake.answerNext(() => new Response(null, { status: 500 }));
            expect(
              (yield* Effect.flip(
                withApiFailures(api.getWidget({ path: { id: 7 } })),
              )).message,
            ).toBe("Internal server error.");
          }),
      );

      effectTest(
        "a redirect nobody followed is a rejection, not drift: no write is claimed",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(() => new Response(null, { status: 304 }));
            const failure = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiRejected",
              operation: "getWidget",
              status: 304,
              message: "API request failed (304).",
            });
          }),
      );

      effectTest(
        "an answer that is not JSON is garbled, with its status, content type and a capped excerpt",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            fake.answerNext(
              () =>
                new Response(
                  "<html><body>Access denied by proxy</body></html>",
                  {
                    status: 200,
                    headers: { "content-type": "text/html; charset=utf-8" },
                  },
                ),
            );
            const failure = yield* Effect.flip(
              withApiFailures(api.getWidget({ path: { id: 7 } })),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiGarbled",
              operation: "GET /widget/7",
              status: 200,
              contentType: "text/html; charset=utf-8",
              excerpt: "<html><body>Access denied by proxy</body></html>",
            });
          }),
      );

      effectTest(
        "an input the operation's schema refuses fails before any request, naming the field and not its value",
        () =>
          Effect.gen(function* () {
            const { fake, client } = yield* setup(mount);
            const api = yield* client;
            const failure = yield* Effect.flip(
              withApiFailures(
                api.addWidget({
                  body: { Name: `${SECRET}-and-far-too-long`, Secret: SECRET },
                }),
              ),
            );
            expect(facts(failure)).toEqual({
              _tag: "ApiInputRejected",
              operation: "addWidget",
              paths: ["body.Name"],
            });
            expect(everything(failure)).not.toContain("canary");
            expect(fake.seen()).toEqual([]);
          }),
      );
    });
  }

  effectTest(
    "a host that does not answer is unreachable, named by its request",
    () =>
      Effect.gen(function* () {
        const closed = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => new Response(),
        });
        const baseUrl = `http://127.0.0.1:${closed.port}`;
        yield* Effect.promise(() => closed.stop(true));
        const { http } = yield* fakeApi(() => new Response()).served;
        const client = yield* apiClient(
          ExampleApi,
          Effect.succeed({ credential: Redacted.make(API_KEY), baseUrl }),
        ).pipe(Effect.provide(http));
        const api = yield* client;
        const failure = yield* Effect.flip(
          withApiFailures(api.getWidget({ path: { id: 7 } })),
        );
        expect(facts(failure)).toEqual({
          _tag: "ApiUnreachable",
          operation: "GET /widget/7",
          // The system's own word for why, which tells a refused connection from a name that does not resolve.
          code: "ECONNREFUSED",
        });
        // The cause is kept for --verbose, described without the key.
        expect("cause" in failure && failure.cause !== undefined).toBe(true);
        expect(describeCause(failure)).not.toBe("no further detail");
        expect(everything(failure)).not.toContain(API_KEY);
        expect(everything(failure)).not.toContain("canary");
      }),
  );
});

describe("why the API was unreachable", () => {
  const failing = (thrown: unknown) =>
    Effect.gen(function* () {
      const http = bunnyHttpClient({
        userAgent: "effect-kit-test/0.0.0",
        fetch: async () => {
          throw thrown;
        },
      });
      const client = yield* apiClient(
        ExampleApi,
        Effect.succeed({
          credential: Redacted.make(API_KEY),
          baseUrl: "http://fake-api.test",
        }),
      ).pipe(Effect.provide(http));
      const api = yield* client;
      return yield* Effect.flip(
        withApiFailures(api.getWidget({ path: { id: 7 } })),
      );
    });

  for (const [name, thrown, code] of [
    [
      "the system's code is kept",
      Object.assign(new Error("getaddrinfo failed"), { code: "ENOTFOUND" }),
      "ENOTFOUND",
    ],
    [
      "a code on what the error wraps is found",
      new Error("fetch failed", {
        cause: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
      }),
      "ETIMEDOUT",
    ],
    [
      "a code that is a sentence is not one: it could quote anything",
      Object.assign(new Error("failed"), {
        code: `could not send AccessKey ${API_KEY}`,
      }),
      undefined,
    ],
    [
      "a code in lower case, a number, or none at all, is not one",
      Object.assign(new Error("failed"), { code: 111 }),
      undefined,
    ],
  ] as const) {
    effectTest(name, () =>
      Effect.gen(function* () {
        const failure = yield* failing(thrown);
        expect(facts(failure)).toEqual({
          _tag: "ApiUnreachable",
          operation: "GET /widget/7",
          code,
        });
        expect(JSON.stringify(facts(failure))).not.toContain(API_KEY);
      }),
    );
  }
});

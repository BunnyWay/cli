import { describe, expect } from "bun:test";
import { Duration, Effect, Option, Redacted } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import { exampleFake } from "../testing/example-api.ts";
import { ExampleApi } from "../testing/example-client.ts";
import { fakeApi } from "../testing/fake-api.ts";
import { apiClient } from "./client.ts";
import { NotLoggedIn } from "./failures.ts";

describe("apiClient", () => {
  effectTest(
    "the credential is resolved when the client is first asked for, and once",
    () =>
      Effect.gen(function* () {
        const fake = exampleFake();
        const mount = yield* fakeApi(fake.handler).inMemory;
        let resolved = 0;
        const client = yield* apiClient(
          ExampleApi,
          Effect.sync(() => {
            resolved += 1;
            return {
              credential: Redacted.make("the-key"),
              baseUrl: mount.baseUrl,
            };
          }),
        ).pipe(Effect.provide(mount.http));
        expect(resolved).toBe(0);
        const first = yield* client;
        yield* first.getWidget({ path: { id: 7 } });
        const second = yield* client;
        yield* second.getWidget({ path: { id: 7 } });
        expect(resolved).toBe(1);
        expect(fake.seen().map((request) => request.accessKey)).toEqual([
          "the-key",
          "the-key",
        ]);
      }),
  );

  effectTest(
    "a first use that is interrupted keeps nothing: the next use resolves the credential again and works",
    () =>
      Effect.gen(function* () {
        const fake = exampleFake();
        const mount = yield* fakeApi(fake.handler).inMemory;
        let resolved = 0;
        const client = yield* apiClient(
          ExampleApi,
          Effect.suspend(() => {
            resolved += 1;
            const access = {
              credential: Redacted.make("the-key"),
              baseUrl: mount.baseUrl,
            };
            // Slow the first time only, as a credential fetched by a request can be.
            return resolved === 1
              ? Effect.delay(Effect.succeed(access), Duration.seconds(5))
              : Effect.succeed(access);
          }),
        ).pipe(Effect.provide(mount.http));
        const first = yield* Effect.timeoutOption(client, Duration.millis(20));
        expect(Option.isNone(first)).toBe(true);
        const api = yield* client;
        expect((yield* api.getWidget({ path: { id: 7 } })).value.Id).toBe(7);
        expect(resolved).toBe(2);
      }),
  );

  effectTest(
    "concurrent first uses resolve the credential once between them",
    () =>
      Effect.gen(function* () {
        const mount = yield* fakeApi(exampleFake().handler).inMemory;
        let resolved = 0;
        const client = yield* apiClient(
          ExampleApi,
          Effect.suspend(() => {
            resolved += 1;
            // Slow enough that every use has started before the first has finished.
            return Effect.delay(
              Effect.succeed({
                credential: Redacted.make("the-key"),
                baseUrl: mount.baseUrl,
              }),
              Duration.millis(30),
            );
          }),
        ).pipe(Effect.provide(mount.http));
        yield* Effect.all(
          Array.from({ length: 10 }, () => client),
          { concurrency: "unbounded" },
        );
        expect(resolved).toBe(1);
      }),
  );

  effectTest("a failed credential is kept: it is not resolved again", () =>
    Effect.gen(function* () {
      const mount = yield* fakeApi(exampleFake().handler).inMemory;
      let resolved = 0;
      const client = yield* apiClient(
        ExampleApi,
        Effect.suspend(() => {
          resolved += 1;
          return Effect.fail(new NotLoggedIn());
        }),
      ).pipe(Effect.provide(mount.http));
      yield* Effect.flip(client);
      yield* Effect.flip(client);
      expect(resolved).toBe(1);
    }),
  );

  effectTest(
    "a failing credential fails the client with that failure, and nothing is sent",
    () =>
      Effect.gen(function* () {
        const fake = exampleFake();
        const mount = yield* fakeApi(fake.handler).inMemory;
        const client = yield* apiClient(
          ExampleApi,
          Effect.fail(new NotLoggedIn()),
        ).pipe(Effect.provide(mount.http));
        const failure = yield* Effect.flip(client);
        expect(failure._tag).toBe("NotLoggedIn");
        expect(fake.seen()).toEqual([]);
      }),
  );

  effectTest(
    "two clients each send their own credential to their own host",
    () =>
      Effect.gen(function* () {
        const fake = exampleFake();
        const mount = yield* fakeApi(fake.handler).inMemory;
        const account = yield* apiClient(
          ExampleApi,
          Effect.succeed({
            credential: Redacted.make("account-key"),
            baseUrl: "http://account.test",
          }),
        ).pipe(Effect.provide(mount.http));
        const zone = yield* apiClient(
          ExampleApi,
          Effect.succeed({
            credential: Redacted.make("zone-password"),
            baseUrl: "http://zone.test",
          }),
        ).pipe(Effect.provide(mount.http));
        yield* (yield* account).getWidget({ path: { id: 7 } });
        yield* (yield* zone).getWidget({ path: { id: 7 } });
        expect(
          fake.seen().map((request) => [request.url, request.accessKey]),
        ).toEqual([
          ["http://account.test/widget/7", "account-key"],
          ["http://zone.test/widget/7", "zone-password"],
        ]);
      }),
  );

  effectTest("the base URL is the one given, over a socket as well", () =>
    Effect.gen(function* () {
      const fake = exampleFake();
      const mount = yield* fakeApi(fake.handler).served;
      const client = yield* apiClient(
        ExampleApi,
        Effect.succeed({
          credential: Redacted.make("the-key"),
          baseUrl: mount.baseUrl,
        }),
      ).pipe(Effect.provide(mount.http));
      const result = yield* (yield* client).getWidget({ path: { id: 7 } });
      expect(result.value.Id).toBe(7);
      expect(fake.seen().map((request) => request.url)).toEqual([
        `${mount.baseUrl}/widget/7`,
      ]);
    }),
  );
});

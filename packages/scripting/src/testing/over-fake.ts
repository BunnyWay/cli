import { type FakeApiMount, fakeApi } from "@bunny.net/effect-kit/testing";
import { type Context, Effect, Layer, Redacted, type Scope } from "effect";
import { type ScriptingServices, scriptingLayer } from "../live.ts";
import { type PullZoneServices, pullZoneLayer } from "../pullzone/live.ts";
import { createFakeApi, type FakeApi } from "./fake-api/handler.ts";

/** The key the fake accepts in these tests. */
export const TEST_KEY = "test-key-not-a-real-one";

export interface ScriptingOverFake {
  /** The fake itself: its state, its request log, its faults. */
  readonly fake: FakeApi;
  /** The ports of both contexts, over the real transport and the fake. */
  readonly services: Context.Context<ScriptingServices | PullZoneServices>;
}

export type Mount = "in memory" | "over a loopback socket";

/**
 * The HTTP adapters of both contexts over a fresh fake API, mounted one of two
 * ways. `key` is the credential the adapters send; the fake accepts
 * `TEST_KEY` only.
 */
export const scriptingOverFake = (
  mount: Mount,
  key: string = TEST_KEY,
): Effect.Effect<ScriptingOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fake = createFakeApi({ validKeys: [TEST_KEY] });
    const api = fakeApi(fake.handle);
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? api.inMemory
      : api.served;
    const access = Effect.succeed({
      credential: Redacted.make(key),
      baseUrl: mounted.baseUrl,
    });
    const services = yield* Layer.build(
      Layer.provide(
        Layer.merge(scriptingLayer(access), pullZoneLayer(access)),
        mounted.http,
      ),
    );
    return { fake, services };
  });

export const MOUNTS: ReadonlyArray<Mount> = [
  "in memory",
  "over a loopback socket",
];

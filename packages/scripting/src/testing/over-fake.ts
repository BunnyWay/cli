import { type FakeApiMount, fakeApi } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Layer, Redacted, type Scope } from "effect";
import { type ScriptingServices, scriptingLayer } from "../live.ts";
import { type PullZoneServices, pullZoneLayer } from "../pullzone/live.ts";
import { fsLocalAssets } from "../storage/adapters/fs-local-assets.ts";
import { LocalAssets } from "../storage/ports/local-assets.ts";
import { StoredAssets } from "../storage/ports/stored-assets.ts";
import { createFakeApi, type FakeApi } from "./fake-api/handler.ts";
import { createFakeStorage, type FakeStorage } from "./fake-api/storage.ts";
import { memoryStoredAssets } from "./memory/stored-assets.ts";
import { storedAssetsOverListener } from "./storage.ts";

/** The key the fake accepts in these tests. */
export const TEST_KEY = "test-key-not-a-real-one";

export interface ScriptingOverFake {
  /** The fake itself: its state, its request log, its faults. */
  readonly fake: FakeApi;
  /**
   * The fake storage host of the same account: its store, and over a
   * loopback socket its request log and its faults. In memory nothing
   * listens: its store is what `StoredAssets` reads and writes.
   */
  readonly storage: FakeStorage;
  /**
   * The ports of the three contexts. Scripting and pull zones over the
   * real transport and the fake API. `StoredAssets` over the fake storage:
   * in memory the in-memory port over its store, with no listener and no
   * HTTP adapter; over a loopback socket the HTTP adapter over a second
   * listener, its endpoint made by `storageEndpointFrom`. `LocalAssets` is
   * the file system's on both: it reaches the machine, and no fake.
   */
  readonly services: Context.Context<
    ScriptingServices | PullZoneServices | StoredAssets | LocalAssets
  >;
}

export type Mount = "in memory" | "over a loopback socket";

/**
 * The HTTP adapters of scripting and pull zones over a fresh fake API,
 * mounted one of two ways, and the storage context over a fresh fake
 * storage host. `key` is the credential the API's adapters send; the fake
 * accepts `TEST_KEY` only. The storage host is another host with another
 * credential: it is never sent `key`, and the API never a zone's password.
 */
export const scriptingOverFake = (
  mount: Mount,
  key: string = TEST_KEY,
): Effect.Effect<ScriptingOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fake = createFakeApi({ validKeys: [TEST_KEY] });
    const fakeMounts = fakeApi(fake.handle);
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? fakeMounts.inMemory
      : fakeMounts.served;
    const access = Effect.succeed({
      credential: Redacted.make(key),
      baseUrl: mounted.baseUrl,
    });
    const api = yield* Layer.build(
      Layer.provide(
        Layer.merge(scriptingLayer(access), pullZoneLayer(access)),
        mounted.http,
      ),
    );
    const storage = createFakeStorage();
    const stored =
      mount === "in memory"
        ? memoryStoredAssets(storage.state).assets
        : (yield* storedAssetsOverListener(storage)).assets;
    const services = api.pipe(
      Context.add(StoredAssets, stored),
      Context.add(LocalAssets, fsLocalAssets()),
    );
    return { fake, storage, services };
  });

export const MOUNTS: ReadonlyArray<Mount> = [
  "in memory",
  "over a loopback socket",
];

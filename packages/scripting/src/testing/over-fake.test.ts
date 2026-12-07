import { describe, expect } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Either, Option, Redacted, Stream } from "effect";
import { ScriptRepository } from "../script/ports/script-repository.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../storage/domain/access.ts";
import { ownsName } from "../storage/domain/asset.ts";
import { assetPathFrom } from "../storage/domain/asset-path.ts";
import { assetsDirectoryFrom } from "../storage/domain/local-failures.ts";
import { sha256From } from "../storage/domain/sha256.ts";
import { LocalAssets } from "../storage/ports/local-assets.ts";
import { StoredAssets } from "../storage/ports/stored-assets.ts";
import { carryOutSync } from "../storage/usecases/carry-out-sync.ts";
import { planAssets } from "../storage/usecases/plan-assets.ts";
import { CANARY } from "./fake-api/seed.ts";
import { sha256Of } from "./fake-api/storage.ts";
import { MOUNTS, scriptingOverFake, TEST_KEY } from "./over-fake.ts";

/**
 * The two hosts of `scriptingOverFake`, and the two credentials: the
 * account's key goes to the API and never to storage, and a zone's
 * password goes to storage and never to the API.
 */

const access = (password: string): StorageAccess => ({
  region: Option.getOrThrow(regionCodeFrom("DE")),
  zone: Either.getOrThrow(zoneNameFrom("assets")),
  password: zonePasswordFrom(Redacted.make(password)),
});

const BYTES = new TextEncoder().encode("hello");
const ASSET = {
  path: Either.getOrThrow(assetPathFrom("hello.txt")),
  length: BYTES.length,
  sha256: Option.getOrThrow(sha256From(sha256Of(BYTES))),
};

describe("scriptingOverFake: storage beside the API", () => {
  for (const mount of MOUNTS) {
    effectTest(
      `${mount}: the storage port reads and writes the fake storage host's store, under the seeded zone's password`,
      () =>
        Effect.gen(function* () {
          const { storage, services } = yield* scriptingOverFake(mount);
          const stored = Context.get(services, StoredAssets);
          const zone = access(CANARY.zonePassword);
          expect(
            (yield* stored.list(zone, ownsName)).map(
              (asset) => `${asset.path}`,
            ),
          ).toEqual(["img/logo.png", "index.html", "legacy.txt"]);
          yield* stored.upload(zone, ASSET, Stream.make(BYTES));
          expect(
            storage.state.zones.get("assets")?.files.get("hello.txt")?.bytes,
          ).toEqual(BYTES);
          // The account's key is no zone's password.
          expect(
            (yield* Effect.flip(stored.list(access(TEST_KEY), ownsName)))._tag,
          ).toBe("ZonePasswordRefused");
          // The local port is there too, and is the file system's.
          expect(Context.get(services, LocalAssets).walk).toBeInstanceOf(
            Function,
          );
        }),
    );
  }

  effectTest(
    "over a loopback socket, the two real adapters together: a directory on disk is planned, sent, verified and what is gone is removed",
    () =>
      Effect.gen(function* () {
        const { storage, services } = yield* scriptingOverFake(
          "over a loopback socket",
        );
        const root = yield* Effect.acquireRelease(
          Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "sync-")))),
          (made) => Effect.sync(() => rmSync(made, { recursive: true })),
        );
        mkdirSync(join(root, "img"));
        mkdirSync(join(root, ".git"));
        writeFileSync(join(root, "index.html"), "<p>new</p>");
        writeFileSync(join(root, "img", "logo.png"), "a new logo");
        writeFileSync(join(root, ".git", "config"), "[core]");
        const zone = access(CANARY.zonePassword);
        const directory = assetsDirectoryFrom(root);
        const planned = yield* Effect.provide(
          planAssets(zone, directory),
          services,
        );
        const outcome = yield* Effect.provide(carryOutSync(planned), services);
        // The seed holds `img/logo.png`, `index.html` and `legacy.txt`: two are replaced, one is gone, and the dot directory is not looked at.
        expect(outcome.uploaded.map((path) => `${path}`)).toEqual([
          "img/logo.png",
          "index.html",
        ]);
        expect(outcome.removed.map((path) => `${path}`)).toEqual([
          "legacy.txt",
        ]);
        expect(outcome.unverified).toEqual([]);
        const held = storage.state.zones.get("assets")?.files;
        // The marker under a dot directory is not the sync's: it is still there.
        expect([...(held?.keys() ?? [])].sort()).toEqual([
          ".bunny/assets.json",
          "img/logo.png",
          "index.html",
        ]);
        expect(new TextDecoder().decode(held?.get("index.html")?.bytes)).toBe(
          "<p>new</p>",
        );
        // Nothing is left to do.
        const again = yield* Effect.provide(
          planAssets(zone, directory),
          services,
        );
        expect(again.plan).toMatchObject({ upload: [], remove: [] });

        // A file that is shorter by the time it is read is that upload's failure, from the directory's side.
        writeFileSync(join(root, "index.html"), "<p>a longer page</p>");
        const second = yield* Effect.provide(
          planAssets(zone, directory),
          services,
        );
        writeFileSync(join(root, "index.html"), "x");
        const cut = yield* Effect.provide(carryOutSync(second), services);
        expect(cut.failedUploads.map((failed) => failed.failure._tag)).toEqual([
          "AssetChanged",
        ]);
      }),
  );

  effectTest(
    "in memory nothing listens for storage: the fake storage host receives no request",
    () =>
      Effect.gen(function* () {
        const { storage, services } = yield* scriptingOverFake("in memory");
        yield* Context.get(services, StoredAssets).list(
          access(CANARY.zonePassword),
          ownsName,
        );
        expect(storage.log).toEqual([]);
      }),
  );

  effectTest(
    "over a loopback socket, the account's key never reaches the storage host, and the zone's password never the API",
    () =>
      Effect.gen(function* () {
        const { fake, storage, services } = yield* scriptingOverFake(
          "over a loopback socket",
        );
        // One request to the API, with the account's key.
        yield* Context.get(services, ScriptRepository).list;
        // An upload and a listing to storage, with the zone's password.
        const stored = Context.get(services, StoredAssets);
        yield* stored.upload(
          access(CANARY.zonePassword),
          ASSET,
          Stream.make(BYTES),
        );
        yield* stored.list(access(CANARY.zonePassword), ownsName);

        // Each listener received something, so that a count of zero below is of something.
        expect(fake.log.length).toBeGreaterThan(0);
        expect(storage.log.length).toBeGreaterThan(0);
        // What each was sent as a credential.
        expect(new Set(fake.log.map((entry) => entry.accessKey))).toEqual(
          new Set([TEST_KEY]),
        );
        expect(new Set(storage.log.map((entry) => entry.accessKey))).toEqual(
          new Set([CANARY.zonePassword]),
        );
        expect(
          storage.log.filter((entry) => entry.accessKey === TEST_KEY),
        ).toEqual([]);
        expect(
          fake.log.filter((entry) => entry.accessKey === CANARY.zonePassword),
        ).toEqual([]);
        // And nothing of a storage request went to the API's listener, or the other way.
        expect(
          fake.log.filter((entry) => entry.path.startsWith("/assets")),
        ).toEqual([]);
        expect(
          storage.log.filter((entry) => entry.path.startsWith("/compute")),
        ).toEqual([]);
      }),
  );
});

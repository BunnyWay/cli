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
import { assetsDirectoryTextFrom } from "../storage/domain/assets-directory.ts";
import {
  MARKER_PATH,
  markedScriptFrom,
  markerBytes,
} from "../storage/domain/marker.ts";
import { sha256From } from "../storage/domain/sha256.ts";
import { accessTo } from "../storage/domain/storage-zone.ts";
import { LocalAssets } from "../storage/ports/local-assets.ts";
import { StorageZones } from "../storage/ports/storage-zones.ts";
import { StoredAssets } from "../storage/ports/stored-assets.ts";
import { ZoneMarker } from "../storage/ports/zone-marker.ts";
import { carryOutSync } from "../storage/usecases/carry-out-sync.ts";
import { createStorageZone } from "../storage/usecases/create-storage-zone.ts";
import { judgedDirectory } from "../storage/usecases/judged-directory.ts";
import { planZoneSync } from "../storage/usecases/plan-zone-sync.ts";
import { ACCOUNT_ID, CANARY } from "./fake-api/seed.ts";
import { sha256Of } from "./fake-api/storage.ts";
import {
  accountOverFake,
  MOUNTS,
  scriptingOverFake,
  TEST_KEY,
} from "./over-fake.ts";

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

/** The script the syncs of this file are for. An invented id. */
const SCRIPT = Option.getOrThrow(markedScriptFrom(1001));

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

    effectTest(
      `${mount}: the marker port reads and writes the same store, under the same password`,
      () =>
        Effect.gen(function* () {
          const { storage, services } = yield* scriptingOverFake(mount);
          const marker = Context.get(services, ZoneMarker);
          const zone = access(CANARY.zonePassword);
          // The seed's file at the marker's path, as it is: the port reads no meaning into it.
          expect(
            Option.map(yield* marker.read(zone), (bytes) =>
              new TextDecoder().decode(bytes),
            ),
          ).toEqual(Option.some("{}\n"));
          yield* marker.write(zone, markerBytes(SCRIPT));
          expect(
            storage.state.zones.get("assets")?.files.get(MARKER_PATH)?.bytes,
          ).toEqual(markerBytes(SCRIPT));
          // What the marker port wrote, the files port does not list: it is under a dot name.
          expect(
            (yield* Context.get(services, StoredAssets).list(zone, ownsName))
              .map((asset) => `${asset.path}`)
              .filter((path) => path.startsWith(".")),
          ).toEqual([]);
          expect((yield* Effect.flip(marker.read(access(TEST_KEY))))._tag).toBe(
            "ZonePasswordRefused",
          );
        }),
    );
  }

  for (const mount of MOUNTS) {
    effectTest(
      `${mount}: a storage zone created through the API's port is on the storage host, and the files and marker ports open it with the password the API answered`,
      () =>
        Effect.gen(function* () {
          const { fake, storage, services } = yield* scriptingOverFake(mount);
          const zone = yield* Effect.provide(
            createStorageZone(
              Either.getOrThrow(zoneNameFrom("fresh-zone")),
              Option.getOrThrow(regionCodeFrom("DE")),
            ),
            services,
          );
          // The same zone under one id in the two fakes: the API's and the storage host's.
          expect(fake.state.storageZones.at(-1)).toMatchObject({
            Id: zone.id,
            Name: "fresh-zone",
          });
          expect(storage.state.zones.get("fresh-zone")?.id).toBe(zone.id);
          const reached = accessTo(zone);
          expect(
            yield* Context.get(services, StoredAssets).list(reached, ownsName),
          ).toEqual([]);
          yield* Context.get(services, ZoneMarker).write(
            reached,
            markerBytes(SCRIPT),
          );
          yield* Context.get(services, StoredAssets).upload(
            reached,
            ASSET,
            Stream.make(BYTES),
          );
          expect([
            ...(storage.state.zones.get("fresh-zone")?.files.keys() ?? []),
          ]).toEqual([MARKER_PATH, "hello.txt"]);
          // The seeded zone's password does not open the new zone, and what was written is not in the seeded zone.
          expect(
            (yield* Effect.flip(
              Context.get(services, StoredAssets).list(
                { ...reached, password: access(CANARY.zonePassword).password },
                ownsName,
              ),
            ))._tag,
          ).toBe("ZonePasswordRefused");
          expect(
            storage.state.zones.get("assets")?.files.has("hello.txt"),
          ).toBe(false);
          // The zone's password went to the storage host and never to the API; the account's key the other way.
          expect(new Set(fake.log.map((entry) => entry.accessKey))).toEqual(
            new Set([TEST_KEY]),
          );
          expect(
            storage.log.filter((entry) => entry.accessKey === TEST_KEY),
          ).toEqual([]);
          expect(Context.get(services, StorageZones).byId).toBeInstanceOf(
            Function,
          );
        }),
    );
  }

  effectTest(
    "over a loopback socket, the real adapters together: a directory on disk is judged, planned, the zone marked, the files sent and verified, and what is gone is removed",
    () =>
      Effect.gen(function* () {
        const { storage, services } = yield* scriptingOverFake(
          "over a loopback socket",
        );
        const root = yield* Effect.acquireRelease(
          Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "sync-")))),
          (made) => Effect.sync(() => rmSync(made, { recursive: true })),
        );
        const site = join(root, "public");
        mkdirSync(join(site, "img"), { recursive: true });
        mkdirSync(join(site, ".git"));
        writeFileSync(join(site, "index.html"), "<p>new</p>");
        writeFileSync(join(site, "img", "logo.png"), "a new logo");
        writeFileSync(join(site, ".git", "config"), "[core]");
        // The deployed file, beside the assets.
        mkdirSync(join(root, "dist"));
        writeFileSync(join(root, "dist", "index.js"), "export default {}");
        const zone = access(CANARY.zonePassword);
        const files = storage.state.zones.get("assets")?.files;
        const directory = yield* Effect.provide(
          judgedDirectory(
            root,
            Either.getOrThrow(assetsDirectoryTextFrom("./public")),
            Option.some(join(root, "dist", "index.js")),
          ),
          services,
        );
        const plan = Effect.provide(
          planZoneSync(zone, directory, SCRIPT),
          services,
        );

        // The seed's file at the marker's path is no marker: the zone is refused, after one request and no listing.
        expect(yield* Effect.flip(plan)).toMatchObject({
          _tag: "ZoneMarkerUnreadable",
        });
        expect(
          storage.log.map((entry) => `${entry.method} ${entry.path}`),
        ).toEqual(["GET /assets/.bunny/assets.json"]);

        // With nothing at the marker's path the zone is unmarked, and it holds files: the plan asks.
        files?.delete(MARKER_PATH);
        const planned = yield* plan;
        expect([planned.standing, planned.consent]).toEqual([
          "unmarked",
          ["unmarked-zone-with-files"],
        ]);
        const before = storage.log.length;
        expect(
          (yield* Effect.flip(
            Effect.provide(
              carryOutSync(planned, { consented: false }),
              services,
            ),
          ))._tag,
        ).toBe("SyncNotConsented");
        expect(storage.log.length).toBe(before);

        const outcome = yield* Effect.provide(
          carryOutSync(planned, { consented: true }),
          services,
        );
        // The seed holds `img/logo.png`, `index.html` and `legacy.txt`: two are replaced, one is gone, and the dot directory is not looked at.
        expect(outcome.uploaded.map((path) => `${path}`)).toEqual([
          "img/logo.png",
          "index.html",
        ]);
        expect(outcome.removed.map((path) => `${path}`)).toEqual([
          "legacy.txt",
        ]);
        expect(outcome.unverified).toEqual([]);
        expect(outcome.notTried).toEqual([]);
        // The marker went up first, before any file, and holds this script's id.
        const sent = storage.log
          .slice(before)
          .map((entry) => `${entry.method} ${entry.path}`);
        expect(sent[0]).toBe("PUT /assets/.bunny/assets.json");
        expect(sent.filter((line) => line.startsWith("PUT")).length).toBe(3);
        expect([...(files?.keys() ?? [])].sort()).toEqual([
          ".bunny/assets.json",
          "img/logo.png",
          "index.html",
        ]);
        expect(files?.get(MARKER_PATH)?.bytes).toEqual(markerBytes(SCRIPT));
        expect(new TextDecoder().decode(files?.get("index.html")?.bytes)).toBe(
          "<p>new</p>",
        );
        // Nothing is left to do, and nothing is asked: the zone is this script's now.
        const again = yield* plan;
        expect(again.plan).toMatchObject({ upload: [], remove: [] });
        expect([again.standing, again.consent]).toEqual(["ours", []]);

        // A file that is shorter by the time it is read is that upload's failure, from the directory's side.
        writeFileSync(join(site, "index.html"), "<p>a longer page</p>");
        const second = yield* plan;
        writeFileSync(join(site, "index.html"), "x");
        const cut = yield* Effect.provide(
          carryOutSync(second, { consented: false }),
          services,
        );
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

/**
 * The fake's `GET /user` and the kit's hand-declared operation, held to
 * each other: the answer is typed by hand on both sides, so nothing but
 * sending the one through the other says they agree.
 */
for (const mount of MOUNTS) {
  describe(`the kit's live Account through the fake API, ${mount}`, () => {
    effectTest(
      "reads the seeded account's id, with one GET of /user sent with the account's key, no query and no body",
      () =>
        Effect.gen(function* () {
          const { fake, account } = yield* accountOverFake(mount);
          const id: string = yield* account.id;
          expect(id).toBe(ACCOUNT_ID);
          // A second use asks nothing.
          yield* account.id;
          expect(
            fake.log.map(
              ({ method, path, query, body, accessKey, status, handled }) => ({
                method,
                path,
                query,
                body,
                accessKey,
                status,
                handled,
              }),
            ),
          ).toEqual([
            {
              method: "GET",
              path: "/user",
              query: [],
              body: undefined,
              accessKey: TEST_KEY,
              status: 200,
              handled: true,
            },
          ]);
        }),
    );

    effectTest(
      "the id is the fake's state: another account's is read as it is, and an empty one is AccountIdMissing",
      () =>
        Effect.gen(function* () {
          const other = yield* accountOverFake(mount);
          other.fake.state.accountId = "another-account";
          const id: string = yield* other.account.id;
          expect(id).toBe("another-account");
          const none = yield* accountOverFake(mount);
          none.fake.state.accountId = "";
          expect((yield* Effect.flip(none.account.id))._tag).toBe(
            "AccountIdMissing",
          );
        }),
    );

    effectTest(
      "a key the fake does not accept is the API's 401 under the operation's name, with the fake's sentence",
      () =>
        Effect.gen(function* () {
          const { fake, account } = yield* accountOverFake(
            mount,
            "another-key-not-a-real-one",
          );
          expect(yield* Effect.flip(account.id)).toMatchObject({
            _tag: "ApiRejected",
            status: 401,
            operation: "getUser",
            message: "Authentication is required.",
          });
          expect(fake.log.map((entry) => entry.status)).toEqual([401]);
        }),
    );

    effectTest(
      "the exchange is traced as its two lines and `body-not-shown`",
      () =>
        Effect.gen(function* () {
          const { events, account } = yield* accountOverFake(mount);
          yield* account.id;
          expect(events.map((event) => event.kind)).toEqual([
            "request",
            "response",
            "body-not-shown",
          ]);
          expect(JSON.stringify(events)).not.toContain(ACCOUNT_ID);
        }),
    );
  });
}

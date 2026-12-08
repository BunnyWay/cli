import { Chunk, Effect, Either, Equal, Option, Redacted, Stream } from "effect";
import type { StorageAccess } from "../../storage/domain/access.ts";
import {
  STORED_DIRECTORIES_LIMIT,
  STORED_ENTRIES_LIMIT,
  type StoredAsset,
} from "../../storage/domain/asset.ts";
import {
  type AssetPath,
  assetPathIn,
  assetSegmentFrom,
  byPath,
  shownName,
} from "../../storage/domain/asset-path.ts";
import {
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StoredListingTooLarge,
  StoredNameRefused,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "../../storage/domain/failures.ts";
import { MARKER_LIMIT, MARKER_PATH } from "../../storage/domain/marker.ts";
import { sha256From } from "../../storage/domain/sha256.ts";
import { folded } from "../../storage/domain/sync-plan.ts";
import type { StoredAssetsService } from "../../storage/ports/stored-assets.ts";
import type { ZoneMarkerService } from "../../storage/ports/zone-marker.ts";
import {
  entriesIn,
  type FakeStorageState,
  type FakeStorageZone,
  sha256Of,
} from "../fake-api/storage.ts";

type Operation = keyof StoredAssetsService | "readMarker" | "writeMarker";

/** One request the in-memory storage was sent: a listing of one directory, an upload, a removal, or the read or the write of the marker. */
export interface MemoryStorageRequest {
  readonly operation: Operation;
  /** The directory listed (`""` is the root), the path uploaded or removed, or the marker's path. */
  readonly path: string;
}

/** Something a test makes a request do in place of its work. */
export interface MemoryStorageFault {
  readonly operation: Operation;
  /** The request's path, exact; every path when left out. */
  readonly path?: string;
  readonly failure: StorageFailure;
  /** How many matching requests it applies to; all of them when left out. */
  readonly times?: number;
  /** Lets this many matching requests through first. */
  readonly after?: number;
}

export interface MemoryStoredAssets {
  readonly assets: StoredAssetsService;
  /** `ZoneMarker` over the same store: its requests are in the same log, meet the same faults and are held by the same `hold`. */
  readonly marker: ZoneMarkerService;
  /** The store: what the zones hold, as they stand. */
  readonly state: FakeStorageState;
  /** Faults, tried in order; the first that matches a request applies to it. */
  readonly faults: MemoryStorageFault[];
  /** The requests that reached the storage, in the order they began. One that was refused for its region is not among them: nothing was sent. */
  readonly requests: ReadonlyArray<MemoryStorageRequest>;
  /** The most requests that were under way at one time. */
  readonly mostInFlight: () => number;
  /** Run by each request once it has begun and before it does anything, when set: to hold requests open, or to make them take a moment. */
  hold: ((request: MemoryStorageRequest) => Effect.Effect<void>) | undefined;
}

export interface MemoryStoredAssetsOptions {
  /**
   * Whether the storage holds one file for all the names that are equal
   * under `folded`, as a server that folds names by case or by Unicode
   * form would: an upload replaces whatever is there under such a name and
   * takes the new spelling, and a removal removes it under any of them.
   */
  readonly foldsNames?: boolean;
  /**
   * Whether the storage takes a body that is not what its checksum says,
   * and stores what arrived under the checksum of what arrived. Whether
   * the real hosts enforce the header is not known: the sync does not rely
   * on it, and this is how a test shows that.
   */
  readonly ignoresChecksum?: boolean;
}

/**
 * `StoredAssets` and `ZoneMarker` over storage held in memory: the fake
 * storage host's own store, with no listener and no HTTP in between, and
 * one log of requests for both ports, so that a test can say which came
 * first. What each answers is what its HTTP adapter answers over that
 * host, which the ports' contracts hold the two to.
 *
 * It knows a region with no host from the store's seed, not from a table
 * of hosts. A password is compared as a redacted value, never revealed.
 */
export const memoryStoredAssets = (
  state: FakeStorageState,
  options: MemoryStoredAssetsOptions = {},
): MemoryStoredAssets => {
  const faults: MemoryStorageFault[] = [];
  const seen = new Map<MemoryStorageFault, number>();
  const requests: MemoryStorageRequest[] = [];
  let inFlight = 0;
  let most = 0;

  const faultFor = (
    request: MemoryStorageRequest,
  ): MemoryStorageFault | undefined => {
    for (const fault of faults) {
      if (fault.operation !== request.operation) continue;
      if (fault.path !== undefined && fault.path !== request.path) continue;
      const count = seen.get(fault) ?? 0;
      seen.set(fault, count + 1);
      const after = fault.after ?? 0;
      if (count < after) continue;
      if (fault.times !== undefined && count >= after + fault.times) continue;
      return fault;
    }
    return undefined;
  };

  /** The zone an access opens: its region must have a host, the zone must be there and the password its own. */
  const zoneOf = (
    access: StorageAccess,
  ): Either.Either<FakeStorageZone, StorageFailure> => {
    if (state.unsupportedRegions.has(access.region)) {
      return Either.left(
        new StorageRegionUnsupported({ region: access.region }),
      );
    }
    const zone = state.zones.get(access.zone);
    return zone !== undefined &&
      Equal.equals(access.password, Redacted.make(zone.password))
      ? Either.right(zone)
      : Either.left(new ZonePasswordRefused({ zone: access.zone }));
  };

  /** One request: counted while it is under way, held if the test holds it, then refused, faulted or done. */
  const request = <A, E>(
    access: StorageAccess,
    sent: MemoryStorageRequest,
    work: (zone: FakeStorageZone) => Effect.Effect<A, E | StorageFailure>,
  ): Effect.Effect<A, E | StorageFailure> =>
    Effect.suspend(() => {
      const region = state.unsupportedRegions.has(access.region);
      if (region) {
        return Effect.fail(
          new StorageRegionUnsupported({ region: access.region }),
        );
      }
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          requests.push(sent);
          inFlight += 1;
          most = Math.max(most, inFlight);
        }),
        () =>
          Effect.zipRight(
            Effect.suspend(() => memory.hold?.(sent) ?? Effect.void),
            Effect.suspend(() => {
              const zone = zoneOf(access);
              if (Either.isLeft(zone)) return Effect.fail(zone.left);
              const fault = faultFor(sent);
              return fault === undefined
                ? work(zone.right)
                : Effect.fail(fault.failure);
            }),
          ),
        () =>
          Effect.sync(() => {
            inFlight -= 1;
          }),
      );
    });

  /** The path a file is held under when one is, under the spelling given or, in a storage that folds names, under any equal to it. */
  const heldAs = (zone: FakeStorageZone, path: string): string | undefined => {
    if (zone.files.has(path)) return path;
    if (options.foldsNames !== true) return undefined;
    const key = folded(path);
    return [...zone.files.keys()].find((held) => folded(held) === key);
  };

  const assets: StoredAssetsService = {
    list: (access, owns) =>
      Effect.gen(function* () {
        const found: StoredAsset[] = [];
        const pending: Option.Option<AssetPath>[] = [Option.none()];
        let entered = 0;
        for (let at = 0; at < pending.length; at += 1) {
          const directory = pending[at] ?? Option.none();
          const within = Option.getOrElse(directory, () => "");
          const entries = yield* request(
            access,
            { operation: "list", path: within },
            (zone) =>
              Effect.sync(() => {
                const held = entriesIn(zone, within);
                // A zone always has a root; a directory below that is gone holds nothing.
                return held ?? [];
              }),
          );
          for (const entry of entries) {
            if (!owns(entry.name)) continue;
            const name = assetSegmentFrom(entry.name);
            if (Either.isLeft(name)) {
              return yield* Effect.fail(
                new StoredNameRefused({
                  directory,
                  name: shownName(entry.name),
                }),
              );
            }
            const path = assetPathIn(directory, name.right);
            if (entry.isDirectory) {
              entered += 1;
              if (entered > STORED_DIRECTORIES_LIMIT) {
                return yield* Effect.fail(new StoredListingTooLarge());
              }
              pending.push(Option.some(path));
              continue;
            }
            if (found.length >= STORED_ENTRIES_LIMIT) {
              return yield* Effect.fail(new StoredListingTooLarge());
            }
            found.push({
              path,
              length: entry.length,
              sha256:
                entry.checksum === null
                  ? Option.none()
                  : sha256From(entry.checksum),
            });
          }
        }
        return found.sort((a, b) => byPath(a.path, b.path));
      }),

    upload: <E>(
      access: StorageAccess,
      asset: Parameters<StoredAssetsService["upload"]>[1],
      body: Stream.Stream<Uint8Array, E>,
    ) =>
      request<void, E>(
        access,
        { operation: "upload", path: asset.path },
        (zone) =>
          Effect.gen(function* () {
            // The body is run to its end before anything is stored: one that fails stores nothing.
            const chunks = Chunk.toReadonlyArray(
              yield* Stream.runCollect(body),
            );
            const bytes = new Uint8Array(
              chunks.reduce((length, chunk) => length + chunk.length, 0),
            );
            let at = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, at);
              at += chunk.length;
            }
            // The checksum of what arrived, never the one that was sent with it.
            const checksum = sha256Of(bytes);
            if (checksum !== asset.sha256 && options.ignoresChecksum !== true) {
              return yield* Effect.fail(new StorageRefused({ status: 400 }));
            }
            const held = heldAs(zone, asset.path);
            if (held !== undefined) zone.files.delete(held);
            zone.files.set(asset.path, { bytes, checksum });
          }),
      ),

    remove: (access, path) =>
      request(access, { operation: "remove", path }, (zone) =>
        Effect.sync(() => {
          const held = heldAs(zone, path);
          return held !== undefined && zone.files.delete(held);
        }),
      ),
  };

  const marker: ZoneMarkerService = {
    read: (access) =>
      request<Option.Option<Uint8Array>, ZoneMarkerUnreadable>(
        access,
        { operation: "readMarker", path: MARKER_PATH },
        (zone) =>
          Effect.suspend(() => {
            const held = zone.files.get(MARKER_PATH);
            if (held === undefined) return Effect.succeed(Option.none());
            // The bound the HTTP adapter reads to: a longer file is not handed on.
            return held.bytes.length > MARKER_LIMIT
              ? Effect.fail(new ZoneMarkerUnreadable({ zone: access.zone }))
              : Effect.succeed(Option.some(held.bytes));
          }),
      ),

    write: (access, bytes) =>
      request(access, { operation: "writeMarker", path: MARKER_PATH }, (zone) =>
        Effect.sync(() => {
          zone.files.delete(MARKER_PATH);
          zone.files.set(MARKER_PATH, { bytes, checksum: sha256Of(bytes) });
        }),
      ),
  };

  const memory: MemoryStoredAssets = {
    assets,
    marker,
    state,
    faults,
    requests,
    mostInFlight: () => most,
    hold: undefined,
  };
  return memory;
};

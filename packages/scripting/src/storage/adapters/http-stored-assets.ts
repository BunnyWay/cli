import { createHash } from "node:crypto";
import { untracedBodies } from "@bunny.net/effect-kit/api";
import {
  baseOf,
  type DownloadFailure,
  type ListFailure,
  make,
  type RemoveFailure,
  regions,
  type StorageClient,
  type UploadFailure,
} from "@bunny.net/storage-client-effect";
import { HttpClient } from "@effect/platform";
import { Effect, Either, Option, Stream } from "effect";
import type { RegionCode, StorageAccess } from "../domain/access.ts";
import {
  type LocalAsset,
  STORED_DIRECTORIES_LIMIT,
  STORED_ENTRIES_LIMIT,
  type StoredAsset,
} from "../domain/asset.ts";
import {
  type AssetPath,
  assetPathIn,
  assetSegmentFrom,
  byPath,
  shownName,
} from "../domain/asset-path.ts";
import { StorageEndpoint } from "../domain/endpoint.ts";
import {
  StorageAnswerUnread,
  type StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  StoredListingTooLarge,
  StoredNameRefused,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import { MARKER_LIMIT, MARKER_PATH } from "../domain/marker.ts";
import { sha256From } from "../domain/sha256.ts";
import type { StoredAssetsService } from "../ports/stored-assets.ts";
import type { ZoneMarkerService } from "../ports/zone-marker.ts";

/**
 * The storage hosts, by region code in lower case: the storage client's
 * own table, under the context's name for it. The table is written once,
 * in the client; it is handed on here so that whoever compares
 * it with another source need not import the client.
 */
export const STORAGE_REGIONS: Readonly<Record<string, string>> = regions;

/**
 * **The choice of address**, and the only one: where the requests for a
 * zone of this region go.
 *
 * - The endpoint must be one `storageEndpointFrom` made: anything else is
 *   a defect, thrown before a host is chosen.
 * - The region must be in the table whichever endpoint is in force, so an
 *   unsupported region is refused over an override too, and that refusal
 *   comes first.
 * - Then the override's address, or the table's.
 */
export const baseFor = (
  endpoint: StorageEndpoint,
  region: RegionCode,
): Either.Either<URL, StorageRegionUnsupported> => {
  if (!StorageEndpoint.is(endpoint)) {
    throw new Error("baseFor was given what storageEndpointFrom did not make.");
  }
  const host = baseOf(region);
  if (Option.isNone(host)) {
    return Either.left(new StorageRegionUnsupported({ region }));
  }
  return Either.right(
    Option.match(endpoint.override, {
      onNone: () => host.value,
      onSome: (address) => new URL(address),
    }),
  );
};

/** A storage client for the zone an access names, or why none can be had before any request. */
export type ClientFor = (
  access: StorageAccess,
) => Effect.Effect<StorageClient, StorageFailure>;

/** A path this context made, refused by the client: the two rules have come apart. Never a failure a caller could act on. */
const pathRefused = (reason: string) =>
  Effect.dieMessage(
    `The storage client refused a path the storage context made (${reason}).`,
  );

/** Storage refuses the zone's password with 401; a 403 is taken for the same. */
const rejected = (access: StorageAccess, status: number): StorageFailure =>
  status === 403
    ? new ZonePasswordRefused({ zone: access.zone })
    : new StorageRefused({ status });

/** The upload's body failed, with what it failed with: kept apart from the client's own failures, whatever it is. */
class BodyFailed<E> {
  constructor(readonly error: E) {}
}

/**
 * `StoredAssets` over storage clients. `clientFor` is asked on every
 * operation, so that what it answers before any request (an endpoint that
 * is refused, a region with no host) is that operation's failure.
 */
export const storedAssetsOver = (clientFor: ClientFor): StoredAssetsService => {
  const entriesOf = (
    client: StorageClient,
    access: StorageAccess,
    directory: Option.Option<AssetPath>,
  ) =>
    // A listing's answer names every file of a directory: the trace says that it has a body, and reads none of it.
    Effect.catchAll(
      untracedBodies(client.list(directory)),
      (failure: ListFailure) => {
        switch (failure._tag) {
          case "StorageClientUnauthorized":
            return Effect.fail(new ZonePasswordRefused({ zone: access.zone }));
          case "StorageClientNotFound":
            // A zone always has a root. A directory below that is gone since it was listed holds nothing.
            return Option.isNone(directory)
              ? Effect.fail(new StorageRefused({ status: 404 }))
              : Effect.succeed([]);
          case "StorageClientRejected":
            return Effect.fail(rejected(access, failure.status));
          case "StorageClientUnreachable":
            return Effect.fail(new StorageUnreachable({ code: failure.code }));
          case "StorageClientAnswerUnread":
            return Effect.fail(new StorageAnswerUnread());
          case "StorageClientPathRefused":
            return pathRefused(failure.reason);
        }
      },
    );

  return {
    list: (access, owns) =>
      Effect.gen(function* () {
        const client = yield* clientFor(access);
        const assets: StoredAsset[] = [];
        const pending: Option.Option<AssetPath>[] = [Option.none()];
        let entered = 0;
        // One directory, then the next: never two requests at a time.
        for (let at = 0; at < pending.length; at += 1) {
          const directory = pending[at] ?? Option.none();
          for (const entry of yield* entriesOf(client, access, directory)) {
            // Asked of the name as storage gave it, before the name is judged.
            if (!owns(entry.ObjectName)) continue;
            const name = assetSegmentFrom(entry.ObjectName);
            if (Either.isLeft(name)) {
              return yield* Effect.fail(
                new StoredNameRefused({
                  directory,
                  name: shownName(entry.ObjectName),
                }),
              );
            }
            const path = assetPathIn(directory, name.right);
            if (entry.IsDirectory) {
              entered += 1;
              if (entered > STORED_DIRECTORIES_LIMIT) {
                return yield* Effect.fail(new StoredListingTooLarge());
              }
              pending.push(Option.some(path));
              continue;
            }
            if (assets.length >= STORED_ENTRIES_LIMIT) {
              return yield* Effect.fail(new StoredListingTooLarge());
            }
            assets.push({
              path,
              length: entry.Length,
              sha256:
                entry.Checksum === null
                  ? Option.none()
                  : sha256From(entry.Checksum),
            });
          }
        }
        return assets.sort((a, b) => byPath(a.path, b.path));
      }),

    upload: <E>(
      access: StorageAccess,
      asset: LocalAsset,
      body: Stream.Stream<Uint8Array, E>,
    ): Effect.Effect<void, E | StorageFailure> =>
      Effect.flatMap(clientFor(access), (client) =>
        Effect.catchAll(
          Effect.asVoid(
            client.upload(
              asset.path,
              Stream.mapError(body, (error) => new BodyFailed(error)),
              { sha256: asset.sha256 },
            ),
          ),
          (failure): Effect.Effect<never, E | StorageFailure> => {
            // The body's own failure, as it failed: never worded as storage's.
            if (failure instanceof BodyFailed) {
              return Effect.fail(failure.error);
            }
            const ofStorage: UploadFailure = failure;
            switch (ofStorage._tag) {
              case "StorageClientUnauthorized":
                return Effect.fail(
                  new ZonePasswordRefused({ zone: access.zone }),
                );
              case "StorageClientNotFound":
                return Effect.fail(new StorageRefused({ status: 404 }));
              case "StorageClientRejected":
                return Effect.fail(rejected(access, ofStorage.status));
              case "StorageClientUnreachable":
                return Effect.fail(
                  new StorageUnreachable({ code: ofStorage.code }),
                );
              case "StorageClientPathRefused":
                return pathRefused(ofStorage.reason);
            }
          },
        ),
      ),

    remove: (access, path) =>
      Effect.flatMap(clientFor(access), (client) =>
        client.remove(path).pipe(
          Effect.as(true),
          Effect.catchAll((failure: RemoveFailure) => {
            switch (failure._tag) {
              case "StorageClientUnauthorized":
                return Effect.fail(
                  new ZonePasswordRefused({ zone: access.zone }),
                );
              case "StorageClientNotFound":
                // Nothing was there: what the removal was for is already so.
                return Effect.succeed(false);
              case "StorageClientRejected":
                return Effect.fail(rejected(access, failure.status));
              case "StorageClientUnreachable":
                return Effect.fail(
                  new StorageUnreachable({ code: failure.code }),
                );
              case "StorageClientPathRefused":
                return pathRefused(failure.reason);
            }
          }),
        ),
      ),
  };
};

/**
 * The one client of this file, for the zone an access names: at the
 * address `baseFor` chooses for the endpoint of this run. `endpoint` is
 * asked before every request, so whoever hands it in decides how often it
 * is worked out. The zone's password stays redacted from the access to
 * the client.
 */
const clientOver =
  (
    endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
    http: HttpClient.HttpClient,
  ): ClientFor =>
  (access) =>
    Effect.flatMap(endpoint, (reached) =>
      Effect.flatMap(
        Effect.suspend(() => baseFor(reached, access.region)),
        (base) =>
          Effect.provideService(
            make({ base, zone: access.zone, accessKey: access.password }),
            HttpClient.HttpClient,
            http,
          ),
      ),
    );

/**
 * `StoredAssets` over the storage hosts. `endpoint` says where storage is
 * in this run, or why it may not be reached.
 */
export const httpStoredAssets = (
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
  http: HttpClient.HttpClient,
): StoredAssetsService => storedAssetsOver(clientOver(endpoint, http));

/**
 * The read of a zone's marker, over this file's client. **For the
 * package only**: `http-zone-marker.ts` is the adapter of `ZoneMarker`
 * and is built on this and on `markerWrite`, so that the storage client
 * stays behind this one file.
 *
 * The path is `MARKER_PATH` and no other, and at most `MARKER_LIMIT` bytes
 * are read. The answer is the marker's content, so the trace says that it
 * has a body and reads none of it (`untracedBodies`). A file that is not
 * there is none; a longer one is `ZoneMarkerUnreadable`.
 */
export const markerRead = (
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
  http: HttpClient.HttpClient,
): ZoneMarkerService["read"] => {
  const clientFor = clientOver(endpoint, http);
  return (access) =>
    Effect.flatMap(clientFor(access), (client) =>
      untracedBodies(
        client.download(MARKER_PATH, { limit: MARKER_LIMIT }),
      ).pipe(
        Effect.map((bytes) => Option.some(bytes)),
        Effect.catchAll(
          (
            failure: DownloadFailure,
          ): Effect.Effect<
            Option.Option<Uint8Array>,
            StorageFailure | ZoneMarkerUnreadable
          > => {
            switch (failure._tag) {
              case "StorageClientUnauthorized":
                return Effect.fail(
                  new ZonePasswordRefused({ zone: access.zone }),
                );
              case "StorageClientNotFound":
                // Nothing at the marker's path: the zone has no marker.
                return Effect.succeed(Option.none());
              case "StorageClientRejected":
                return Effect.fail(rejected(access, failure.status));
              case "StorageClientUnreachable":
                return Effect.fail(
                  new StorageUnreachable({ code: failure.code }),
                );
              case "StorageClientAnswerUnread":
                // Longer than a marker is read: whatever it is, it is not one.
                return Effect.fail(
                  new ZoneMarkerUnreadable({ zone: access.zone }),
                );
              case "StorageClientPathRefused":
                return pathRefused(failure.reason);
            }
          },
        ),
      ),
    );
};

/**
 * The write of a zone's marker, over this file's client. **For the
 * package only**, as `markerRead` is. It is the adapter's own upload, to
 * `MARKER_PATH`, with the checksum of the bytes it is given: its failures
 * are an upload's, and its body is left out of the trace as any upload's
 * is, by its content type.
 */
export const markerWrite = (
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
  http: HttpClient.HttpClient,
): ZoneMarkerService["write"] => {
  const { upload } = storedAssetsOver(clientOver(endpoint, http));
  return (access, bytes) => {
    const sha256 = sha256From(createHash("sha256").update(bytes).digest("hex"));
    if (Option.isNone(sha256)) {
      return Effect.dieMessage("A SHA-256 was not 64 characters.");
    }
    return upload(
      access,
      { path: MARKER_PATH, length: bytes.length, sha256: sha256.value },
      Stream.make(bytes),
    );
  };
};

import type { StorageZoneModel } from "@bunny.net/api-client-effect-core";
import {
  type CredentialFailure,
  readAnswer,
  undeclaredSuccessBody,
  untracedBodies,
  withApiFailures,
  withoutAnswerBodies,
} from "@bunny.net/effect-kit/api";
import { Effect, Option, Redacted, Schema } from "effect";
import { type ZoneName, zonePasswordFrom } from "../domain/access.ts";
import {
  named,
  type StorageZone,
  StorageZoneUnread,
  storageZoneFrom,
  storageZoneIdFrom,
  type ZoneFacts,
} from "../domain/storage-zone.ts";
import type { StorageZonesService } from "../ports/storage-zones.ts";
import { OPERATIONS, type StorageCoreApiService } from "./core-api.ts";

/** What this adapter reads of a storage zone as the generated client decoded it. `ReadOnlyPassword` and `PullZones` are not among them: nothing here names them, so neither can reach the model. */
type ReadOfZone = Pick<
  typeof StorageZoneModel.Type,
  "Id" | "Name" | "Region" | "Password" | "Deleted"
>;

/**
 * What an answer states of a zone, for the domain to read. The password
 * is made a `ZonePassword` in the expression that reads it: it is a
 * redacted value from here on, and a zone with none, or an empty one, has
 * none. A field the API sends as `null` is one it left out, and a zone it
 * does not mark is not deleted.
 */
const factsOf = (wire: ReadOfZone): ZoneFacts => ({
  id: wire.Id,
  name: wire.Name ?? undefined,
  region: wire.Region ?? undefined,
  password:
    wire.Password === undefined ||
    wire.Password === null ||
    wire.Password === ""
      ? Option.none()
      : Option.some(zonePasswordFrom(Redacted.make(wire.Password))),
  deleted: wire.Deleted === true,
});

/** What is read of the answer to an add: the new zone's id, and nothing else of the zone it holds. */
const WireAdded = Schema.Struct({ Id: Schema.Number });

/**
 * `StorageZones` over the core API.
 *
 * **Every answer here is a whole storage zone**, or a list of them: its
 * two passwords, and every pull zone that serves from it with its keys,
 * its origin and its rules. Redaction by name cannot be trusted with
 * that, so each of the three requests is made under `untracedBodies`
 * (`--verbose` shows its two lines and no body), and each operation's
 * failures go through `withoutAnswerBodies` last (no failure holds a body
 * or quotes one). The adapter keeps of an answer what the model holds: an
 * id, a name, a region and a password.
 *
 * The list is asked with `search` alone: no page and no page size, so the
 * API's own first page is what is searched, and never `includeDeleted`.
 * What the API's search matches is not known (the fake's matches any
 * part of a name), so the whole-name find is the domain's (`named`).
 */
export const coreStorageZones = (
  core: Effect.Effect<StorageCoreApiService, CredentialFailure>,
): StorageZonesService => {
  /** The zone of an id, read whole. `asked` is the name it was looked for under, for the failure of a zone that cannot be used. */
  const read = (
    id: Parameters<StorageZonesService["byId"]>[0],
    asked: Option.Option<ZoneName>,
  ) =>
    withoutAnswerBodies(
      Effect.gen(function* () {
        const api = yield* core;
        const answer = yield* untracedBodies(
          withApiFailures(api.readZone({ path: { id } })),
        );
        return yield* storageZoneFrom(factsOf(answer.value), asked);
      }),
    );

  return {
    byId: (id) => read(id, Option.none()),

    byName: (name) =>
      withoutAnswerBodies(
        Effect.gen(function* () {
          const api = yield* core;
          const answer = yield* untracedBodies(
            withApiFailures(api.listZones({ query: { search: name } })),
          );
          const found = named(
            answer.value.map((zone) => ({
              id: zone.Id,
              name: zone.Name ?? undefined,
              deleted: zone.Deleted === true,
            })),
            name,
          );
          if (Option.isNone(found)) return Option.none<StorageZone>();
          const id = Option.flatMap(
            Option.fromNullable(found.value.id),
            storageZoneIdFrom,
          );
          if (Option.isNone(id)) {
            return yield* Effect.fail(
              new StorageZoneUnread({ zone: Option.some(name), missing: "id" }),
            );
          }
          // Read again by its id before its password is used: the list is a search, and what it holds of a zone is not what this context reads.
          return Option.some(yield* read(id.value, Option.some(name)));
        }),
      ),

    add: (name, region) =>
      // A second fence, which no test holds: every failure of a 2xx answer of `add` is already rewritten below before it leaves (an undeclared success is read, and one no id can be read from becomes this adapter's own failure, which holds nothing of it), so the tests pass without this wrapper (measured in the review of 2026-12-04); it stays so that a failure added later holds no body either.
      withoutAnswerBodies(
        Effect.gen(function* () {
          const api = yield* core;
          const answer = yield* untracedBodies(
            withApiFailures(
              // The API names a region in capitals. No replication region is sent: the zone is in one region.
              api.addZone({
                body: { Name: name, Region: region.toUpperCase() },
              }),
            ),
          ).pipe(
            Effect.map(
              ({ status, value }): AddAnswer => ({
                status,
                body: value,
              }),
            ),
            // A zone sent under a success status the spec does not declare is read all the same: the write has happened, and its id is what the caller needs.
            Effect.catchIf(
              (failure) => Option.isSome(undeclaredSuccessBody(failure)),
              (failure) =>
                Effect.succeed<AddAnswer>({
                  status: "status" in failure ? failure.status : 0,
                  body: Option.getOrUndefined(undeclaredSuccessBody(failure)),
                }),
            ),
          );
          const added = yield* readAnswer(
            WireAdded,
            OPERATIONS.addZone,
            answer.status,
          )(answer.body);
          return yield* Option.match(storageZoneIdFrom(added.Id), {
            onNone: () => Effect.fail(unreadAdd(name)),
            onSome: (id) => Effect.succeed(id),
          });
        }).pipe(
          // The API said yes and no id can be read from what it sent: a body that does not fit, a page of text, JSON cut short. The zone was added.
          Effect.catchIf(
            (failure): boolean =>
              (failure._tag === "ApiDrift" || failure._tag === "ApiGarbled") &&
              failure.status >= 200 &&
              failure.status < 300,
            () => Effect.fail(unreadAdd(name)),
          ),
        ),
      ),
  };
};

/** The answer to an add, under whichever success status it came: the status, and the body before this adapter reads it. */
interface AddAnswer {
  readonly status: number;
  readonly body: unknown;
}

const unreadAdd = (name: ZoneName): StorageZoneUnread =>
  new StorageZoneUnread({ zone: Option.some(name), missing: "id" });

/**
 * What every site use case starts from: the storage zone, the state file in
 * it (`STATE_PATH`: the site's name, its pull zone, its deploys and which is
 * live) and the pull zone that file names.
 */
import { Files, read, type ZoneAddress } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import { InvalidObject, ObjectNotFound } from "../../kernel/errors.ts";
import { idFrom, PullZoneId, type StorageZoneId } from "../../kernel/ids.ts";
import { sha256 } from "../../kernel/ports/index.ts";
import * as Storage from "../../storage/index.ts";
import { STATE_PATH, type StateWire, stateBytes, stateFromBytes, type ZoneFacts } from "../mapping.ts";

const OBJECT = "Site";

export const facts = (zone: Storage.StorageZone): ZoneFacts => ({
  id: zone.id,
  name: zone.name,
  region: zone.region,
  tier: zone.tier,
});

/** The state file, if the zone has one. */
export const stateOf = (id: number, where: ZoneAddress) =>
  Effect.gen(function* () {
    const files = yield* Files;
    const bytes = yield* files.get(where, STATE_PATH);
    if (Option.isNone(bytes)) return Option.none<StateWire>();
    return Option.some(yield* stateFromBytes(id, bytes.value));
  });

export const writeState = (where: ZoneAddress, state: StateWire) =>
  Effect.gen(function* () {
    const files = yield* Files;
    const bytes = stateBytes(state);
    yield* files.put(where, STATE_PATH, bytes, yield* sha256(bytes));
  });

/** The zone, its state and the pull zone it names: everything a site is made of. */
export const readParts = (id: StorageZoneId) =>
  Effect.gen(function* () {
    const zone = yield* Storage.readStorageZone(id).pipe(
      Effect.catchTag("ObjectNotFound", () => Effect.fail(new ObjectNotFound({ object: OBJECT, id }))),
    );
    const state = yield* stateOf(id, Storage.zoneAddress(zone));
    if (Option.isNone(state)) {
      return yield* new ObjectNotFound({ object: OBJECT, id, reason: `storage zone ${id} has no ${STATE_PATH}` });
    }
    const pullZoneId = idFrom(PullZoneId, state.value.pullZoneId);
    if (Option.isNone(pullZoneId)) {
      return yield* new InvalidObject({ object: OBJECT, id, issue: `${STATE_PATH} names no pull zone` });
    }
    const pullZone = yield* read("pullzones.get", { params: { id: pullZoneId.value } });

    return { zone, state: state.value, pullZone, pullZoneId: pullZoneId.value };
  });

export type Parts = Effect.Success<ReturnType<typeof readParts>>;

/** The site, as a result names it. */
export const ref = (parts: Parts) => ({ id: parts.zone.id, name: parts.state.name });

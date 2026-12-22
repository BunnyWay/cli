/**
 * A library's storage replicas, over the `Api` port. The library update has
 * no field for them: they're its storage zone's `ReplicationZones`, which
 * takes the whole list, so `add` sends the replicas there plus the new ones.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type {
  StreamLibrariesReplicationRegionsAddInput,
  StreamLibrariesReplicationRegionsListInput,
} from "../generated/inputs.ts";
import { idFrom, StorageZoneId, type VideoLibraryId } from "../kernel/ids.ts";
import { Planning } from "../kernel/ports/index.ts";
import { libraryRef } from "./mapping.ts";
import { type LibraryReplication, planReplicas, type ReplicationArgs, replicasOf, replication } from "./model.ts";

const libraryOf = (id: VideoLibraryId) => read("stream.libraries.get", { params: { id } });

/** `stream libraries replication-regions list`. */
export const listReplication = (
  args: ReplicationArgs,
  id: VideoLibraryId,
  _: StreamLibrariesReplicationRegionsListInput,
) =>
  Effect.map(libraryOf(id), (library) =>
    replication(libraryRef(id, library), replicasOf(library.ReplicationRegions, args), args),
  );

/** `stream libraries replication-regions add`: the new regions, or nothing sent when there are none. */
export const addReplication = (
  args: ReplicationArgs,
  id: VideoLibraryId,
  input: StreamLibrariesReplicationRegionsAddInput,
) =>
  Effect.gen(function* () {
    const library = yield* libraryOf(id);
    const current = replicasOf(library.ReplicationRegions, args);
    const { unknown, added } = planReplicas(input.regions, current, args);
    if (unknown.length > 0) {
      return yield* new CommandInputError({
        message: `Not a region a library can replicate to: ${unknown.join(", ")}. Pick from ${args.regions.filter((code) => code !== args.main).join(", ")}`,
      });
    }
    if (added.length > 0) {
      const zone = yield* Option.match(idFrom(StorageZoneId, library.StorageZoneId ?? 0), {
        onNone: () => Effect.fail(new CommandInputError({ message: "This library has no storage zone to replicate" })),
        onSome: Effect.succeed,
      });
      yield* run("storage.zones.update", { params: { id: zone }, body: { ReplicationZones: [...current, ...added] } });
    }
    const plan = yield* Planning;
    if (plan && added.length === 0) plan.steps.push("would note: every region asked for is a replica already");

    return replication(libraryRef(id, library), [...current, ...added], args, added) satisfies LibraryReplication;
  });

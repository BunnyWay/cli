/**
 * A video library's storage replicas, as the released CLI's
 * `stream libraries create --replication-regions` and `add regions` treat
 * them: a fixed main region, and replicas that can be added, never removed.
 *
 * | Business object    | Resources                                                                     |
 * | ------------------ | ----------------------------------------------------------------------------- |
 * | LibraryReplication | The library (`stream.libraries.get`), its storage zone (`storage.zones.update`) |
 */
import { Schema } from "effect";
import { VideoLibraryId } from "../kernel/ids.ts";

/** Which library. */
export const LibraryRef = Schema.Struct({ id: VideoLibraryId, name: Schema.String });
export type LibraryRef = typeof LibraryRef.Type;

/** The overlay's region codes (`args`): the main region, and every region a library can be stored in. */
export const ReplicationArgs = Schema.Struct({ main: Schema.String, regions: Schema.Array(Schema.String) });
export type ReplicationArgs = typeof ReplicationArgs.Type;

export const LibraryReplication = Schema.Struct({
  library: LibraryRef,
  /** Where every video is stored first. */
  main: Schema.String,
  /** Every region it's replicated to, besides the main one. */
  replicas: Schema.Array(Schema.String),
  /** Added by this run (`add`); empty when every one asked for was there already. */
  added: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Regions it could still add. */
  available: Schema.Array(Schema.String),
});
export type LibraryReplication = typeof LibraryReplication.Type;

/** Codes upper-cased, each once, in order. */
export const regionCodes = (values: ReadonlyArray<string>) => [
  ...new Set(values.map((value) => value.trim().toUpperCase()).filter((value) => value !== "")),
];

/** A library's replicas from its `ReplicationRegions`, without the main region. */
export const replicasOf = (regions: ReadonlyArray<string> | null | undefined, args: ReplicationArgs) =>
  regionCodes(regions ?? []).filter((code) => code !== args.main);

/** Which of `requested` aren't codes at all, and which are new. */
export const planReplicas = (
  requested: ReadonlyArray<string>,
  current: ReadonlyArray<string>,
  args: ReplicationArgs,
) => {
  const codes = regionCodes(requested);
  return {
    unknown: codes.filter((code) => !args.regions.includes(code)),
    added: codes.filter((code) => code !== args.main && args.regions.includes(code) && !current.includes(code)),
  };
};

export const replication = (
  library: LibraryRef,
  replicas: ReadonlyArray<string>,
  args: ReplicationArgs,
  added?: ReadonlyArray<string>,
): LibraryReplication => ({
  library,
  main: args.main,
  replicas: [...replicas],
  ...(added ? { added: [...added] } : {}),
  available: args.regions.filter((code) => code !== args.main && !replicas.includes(code)),
});

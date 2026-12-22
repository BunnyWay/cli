/**
 * A storage zone as a person means it: where files live, how to reach them
 * (the storage API's hostname and password), and the pull zones that serve
 * them over the CDN.
 *
 * | Business object | Resources                                              |
 * | --------------- | ------------------------------------------------------ |
 * | StorageZone     | Storage zone (`storage.zones.get`)                      |
 * | pullZones       | The zone's pull zones, as the storage zone lists them   |
 * | connection      | The storage zone's hostname and password                |
 */
import { Schema } from "effect";
import { invariants, type StorageZonesCreateInput, StorageZonesCreateTier } from "../generated/inputs.ts";
import { PullZoneId, StorageZoneId } from "../kernel/ids.ts";
import { firstProblem } from "../kernel/input.ts";

/** HDD (Standard) or SSD (Edge): the tiers `create` offers, as the overlay declares them. */
export const Tier = StorageZonesCreateTier;
export type Tier = typeof Tier.Type;

export const ServingPullZone = Schema.Struct({
  id: PullZoneId,
  name: Schema.NonEmptyString,
  url: Schema.String,
});

export const Connection = Schema.Struct({
  /** The storage API host for the zone's region. */
  hostname: Schema.NonEmptyString,
  /** Lowercase region code, as storage SDKs take it. */
  region: Schema.NonEmptyString,
  password: Schema.String,
});

/**
 * How other tools reach a zone's files (`bunny storage connection`): FTP and
 * the HTTP API take the zone's name and a password at its host; S3, when the
 * zone was made with it, takes them at its endpoint. The password is absent
 * unless it was asked for.
 */
export const StorageConnection = Schema.Struct({
  id: StorageZoneId,
  /** The storage API and FTP host for the zone's region. */
  hostname: Schema.NonEmptyString,
  /** The HTTP API's address for the zone's files: the host, then the zone's name. */
  baseUrl: Schema.String,
  /** The zone's name: FTP's username, S3's access key id. */
  username: Schema.NonEmptyString,
  /** Lowercase region code, as storage SDKs take it. */
  region: Schema.NonEmptyString,
  /** The read-only password rather than the one that can write. */
  readOnly: Schema.Boolean,
  /** Only with --show-password. */
  password: Schema.OptionFromNullOr(Schema.String),
  /** The S3 endpoint; none when the zone was made without S3 (it can't be turned on later). */
  s3Endpoint: Schema.OptionFromNullOr(Schema.String),
  /** With --format: which client's config `config` is. */
  format: Schema.optionalKey(Schema.String),
  /** With --format: the client's config, password included. Text output prints it alone. */
  config: Schema.optionalKey(Schema.String),
});
export type StorageConnection = typeof StorageConnection.Type;

/** One client config `--format` can print, as the overlay declares it (generator/overlay/content/storage/formats.jsonc). */
export const ClientFormat = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** `s3`: the zone needs S3. `http`: any zone. */
  needs: Schema.Literals(["s3", "http"]),
  /** Quote each value for a shell's `eval`. */
  shellQuote: Schema.optionalKey(Schema.Boolean),
  lines: Schema.Array(Schema.String),
});
export type ClientFormat = typeof ClientFormat.Type;

/** The `args` the overlay gives `storage connection`. */
export const ConnectionArgs = Schema.Struct({
  formats: Schema.Array(ClientFormat),
  /** The Storage SDK's `StorageRegion` member for each region code. */
  sdkRegions: Schema.Record(Schema.String, Schema.String),
});
export type ConnectionArgs = typeof ConnectionArgs.Type;

/** A zone that replicates to its own main region: a rule clauses can't say, so it's code. */
const replicatesToItself = (zone: { readonly region: string; readonly replicas: ReadonlyArray<string> }) =>
  zone.replicas.includes(zone.region) ? "a zone doesn't replicate to its own main region" : undefined;

export const StorageZone = Schema.Struct({
  id: StorageZoneId,
  name: Schema.NonEmptyString,
  region: Schema.NonEmptyString,
  tier: Tier,
  replicas: Schema.Array(Schema.String),
  pullZones: Schema.Array(ServingPullZone),
  connection: Connection,
}).pipe(
  Schema.check(
    // The SSD rule is the IR's invariant, the very entry `create` checks its input with.
    Schema.makeFilter((zone) => firstProblem([replicatesToItself, invariants["storage.ssd-region"]], zone)),
  ),
);
export type StorageZone = typeof StorageZone.Type;

/** What `create` makes: a zone and, when wanted, the pull zone serving it and a domain on that. */
export interface CreateRequest {
  readonly name: string;
  readonly region: string;
  readonly tier: Tier;
  readonly pullZone: boolean;
  readonly domain?: string;
  /** Regions to replicate to. */
  readonly replicas?: ReadonlyArray<string>;
}

/**
 * A domain implies a pull zone; no answer and no domain means none. (`--domain`
 * with `--no-pull-zone` never gets here: create's input rules refuse it.)
 */
export const createRequest = (input: StorageZonesCreateInput): CreateRequest => ({
  name: input.name,
  region: input.region,
  tier: input.tier,
  pullZone: input.pullZone ?? input.domain !== undefined,
  ...(input.domain !== undefined ? { domain: input.domain } : {}),
  ...(input.replicas !== undefined ? { replicas: input.replicas } : {}),
});

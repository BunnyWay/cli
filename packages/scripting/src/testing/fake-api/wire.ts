/**
 * What the fake sends, typed by the generated Compute and Core clients.
 *
 * Each type starts from the wire type of a generated schema, the spec's own
 * description of an answer, and says where the fake differs from it:
 *
 * - `Narrowed`: the fake commits to less than the spec allows (a name that
 *   is never `null`, an array that is always there). The compiler checks
 *   that each still fits the spec.
 * - `Beyond`: the fake sends what the spec does not allow. These are the
 *   deliberate disagreements, and `spec.test.ts` lists the answers they
 *   reach.
 *
 * The types say only what the spec says. Where the recording corrected the
 * fake, the spec allowed both answers (a date with no zone is still a
 * string, `-1` is still a number), so these types could not have caught it:
 * what ties an answer to the API is the conformance test, not this file.
 */
import type {
  DeployConfigurationModel,
  EdgeScriptModel,
  EdgeScriptReleaseModel,
  EdgeScriptSecretModel,
  EdgeScriptStatisticsModel,
  EdgeScriptVariableModel,
  LinkedPullZone,
  SourceCodeIntegrationModel,
  SourceCodeRepositorySettingsModel,
} from "@bunny.net/api-client-effect-compute";
import type {
  DnsZoneModel,
  HostnameModel,
  PullZoneModel,
  StorageZoneModel,
} from "@bunny.net/api-client-effect-core";
import type { Schema } from "effect";

/** The wire type of a generated schema: what the spec says the API sends. */
export type Wire<S extends Schema.Schema.Any> = Schema.Schema.Encoded<S>;

/**
 * A wire type as the fake holds it: every key of the spec present and
 * writable, at this level. A nested object keeps the spec's optional keys
 * unless it is narrowed to a `Sent` of its own, as `WireIntegration` is.
 *
 * `Narrowed` must name keys of the spec with types the spec accepts; a key
 * written as optional there is still required. `Beyond` must name other keys
 * of the spec, with types the spec does not accept.
 */
export type Sent<
  Spec,
  Narrowed extends {
    [K in keyof Narrowed]: K extends keyof Spec ? Spec[K] : never;
  },
  Beyond extends {
    [K in keyof Beyond]: K extends Exclude<keyof Spec, keyof Narrowed>
      ? Beyond[K] extends Spec[K]
        ? never
        : unknown
      : never;
  } = Record<never, never>,
> = {
  [K in Exclude<keyof Spec, keyof Narrowed | keyof Beyond>]: Exclude<
    Spec[K],
    undefined
  >;
} & { [K in keyof Narrowed]-?: Narrowed[K] } & {
  [K in keyof Beyond]-?: Beyond[K];
};

type Unchanged = Record<never, never>;

export type WireVariable = Sent<
  Wire<typeof EdgeScriptVariableModel>,
  { Name: string }
>;

export type WireSecret = Sent<
  Wire<typeof EdgeScriptSecretModel>,
  { Name: string }
>;

export type WireRelease = Sent<
  Wire<typeof EdgeScriptReleaseModel>,
  Unchanged,
  {
    /** `null` for a release that was never published. The spec has no `null` there and no recording shows one; the adapter reads it as "no date". */
    DatePublished: string | null;
  }
>;

export type WireLinkedPullZone = Sent<
  Wire<typeof LinkedPullZone>,
  { PullZoneName: string; DefaultHostname: string }
>;

/** A script's link to a repository, with every key of each of its parts. */
export type WireIntegration = Sent<
  Wire<typeof SourceCodeIntegrationModel>,
  {
    RepositorySettings: Sent<
      Wire<typeof SourceCodeRepositorySettingsModel>,
      Unchanged
    > | null;
    DeployConfiguration: Sent<
      Wire<typeof DeployConfigurationModel>,
      Unchanged
    > | null;
  }
>;

export type WireScript = Sent<
  Wire<typeof EdgeScriptModel>,
  {
    Name: string;
    Integration: WireIntegration | null;
    EdgeScriptVariables: WireVariable[];
    LinkedPullZones: WireLinkedPullZone[];
  }
>;

export type WireStatistics = Sent<
  Wire<typeof EdgeScriptStatisticsModel>,
  {
    RequestsServedChart: Record<string, number>;
    AverageCpuTimeChart: Record<string, number>;
    TotalCpuTimeChart: Record<string, number>;
  }
>;

/**
 * Part of a wire type: the keys the fake sends of a model it does not hold
 * whole: the spec lists far more keys for a pull zone than the commands
 * read. `Kept` must name keys of the spec with types the spec accepts, and
 * each is required. It is one level deep, like `Sent`, and a key the spec
 * gains is not noticed: a model the fake holds whole is a `Sent`.
 */
export type Part<
  Spec,
  Kept extends {
    [K in keyof Kept]: K extends keyof Spec ? Spec[K] : never;
  },
> = { [K in keyof Kept]-?: Kept[K] };

/** A hostname of a pull zone, held whole: certificate and key included, where two canaries of the snapshots sit. */
export type WireHostname = Sent<Wire<typeof HostnameModel>, { Value: string }>;

export type WirePullZone = Part<
  Wire<typeof PullZoneModel>,
  {
    Id: number;
    Name: string;
    OriginUrl: string;
    Enabled: boolean;
    Hostnames: WireHostname[];
  }
>;

export type WireDnsZone = Part<
  Wire<typeof DnsZoneModel>,
  { Id: number; Domain: string }
>;

export type WireStorageZone = Part<
  Wire<typeof StorageZoneModel>,
  {
    Id: number;
    Name: string;
    Region: string;
    Password: string;
    PullZones: Array<
      Part<Wire<typeof PullZoneModel>, { Id: number; Name: string }>
    >;
  }
>;

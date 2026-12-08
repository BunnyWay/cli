import {
  BunnyCompute,
  type BunnyComputeService,
} from "@bunny.net/api-client-effect-compute";
import type {
  BunnyCredentials,
  ClientOptions,
} from "@bunny.net/api-client-effect-runtime";
import type { HttpClient } from "@effect/platform";
import { Effect } from "effect";

/** The operations this package calls, by the name the generated client gives them and a failure reports them under. */
export const OPERATIONS = {
  getScript: "getEdgeScriptByIdEndpointGetEdgeScriptById",
  listScripts: "listEdgeScriptsEndpointListEdgeScriptsByAccount",
  listReleases: "getEdgeScriptReleaseEndpointGetReleases",
  listSecrets: "listEdgeScriptSecretsEndpointListEdgeScriptSecrets",
  statistics: "edgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpoint",
  uploadCode: "uploadEdgeScriptCodeEndpointSetCode",
  publishLatest: "publishEdgeScriptReleaseEndpointPublish",
  publishRelease: "publishEdgeScriptReleaseEndpointPublish2",
  setVariable: "upsertEdgeScriptVariableEndpointUpsertEdgeScriptVariable",
  setSecret: "upsertEdgeScriptSecretEndpointUpsertEdgeScriptSecret",
  createScript: "createEdgeScriptEndpointAddScript",
  deleteScript: "deleteEdgeScriptEndpointDelete",
  deleteVariable: "deleteEdgeScriptVariableEndpointDeleteVariable",
  deleteSecret: "deleteEdgeScriptSecretEndpointDeleteSecret",
} as const satisfies Record<string, keyof BunnyComputeService>;

/**
 * The Compute client as this package uses it: the generated operations it
 * calls, under the names the adapters know them by, and none it does not.
 */
export type ComputeApiService = {
  readonly [K in keyof typeof OPERATIONS]: BunnyComputeService[(typeof OPERATIONS)[K]];
};

/** Builds the service for one host, the way a generated client does. */
export const ComputeApi = {
  make: (
    options: ClientOptions = {},
  ): Effect.Effect<
    ComputeApiService,
    never,
    HttpClient.HttpClient | BunnyCredentials
  > =>
    Effect.map(BunnyCompute.make(options), (generated) => ({
      getScript: generated[OPERATIONS.getScript],
      listScripts: generated[OPERATIONS.listScripts],
      listReleases: generated[OPERATIONS.listReleases],
      listSecrets: generated[OPERATIONS.listSecrets],
      statistics: generated[OPERATIONS.statistics],
      uploadCode: generated[OPERATIONS.uploadCode],
      publishLatest: generated[OPERATIONS.publishLatest],
      publishRelease: generated[OPERATIONS.publishRelease],
      setVariable: generated[OPERATIONS.setVariable],
      setSecret: generated[OPERATIONS.setSecret],
      createScript: generated[OPERATIONS.createScript],
      deleteScript: generated[OPERATIONS.deleteScript],
      deleteVariable: generated[OPERATIONS.deleteVariable],
      deleteSecret: generated[OPERATIONS.deleteSecret],
    })),
};

/** The client as the adapters hold it: built on first use, with the account's credential. */
export type Compute<E> = Effect.Effect<ComputeApiService, E>;

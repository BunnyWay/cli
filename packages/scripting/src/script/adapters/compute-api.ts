import {
  BunnyCompute,
  type BunnyComputeService,
  EdgeScriptModel,
  EdgeScriptReleaseModel,
  GetEdgeScriptByIdEndpointGetEdgeScriptByIdInput,
  GetEdgeScriptReleaseEndpointGetReleasesInput,
  ListEdgeScriptsEndpointListEdgeScriptsByAccountInput,
  PaginationListModelOfEdgeScriptModel,
  PaginationListModelOfEdgeScriptReleaseModel,
  securitySchemes,
} from "@bunny.net/api-client-effect-compute";
import {
  type BunnyClientError,
  BunnyCredentials,
  type ClientContext,
  type ClientOptions,
  executeOperation,
  type OperationDescriptor,
  type OperationFailure,
  type ResponseSpec,
  type ResponseUnion,
} from "@bunny.net/api-client-effect-runtime";
import { HttpClient } from "@effect/platform";
import { Effect, Schema } from "effect";

/**
 * The Compute client as this package uses it: the generated operations,
 * with one workaround, to remove with a fix in `bunnynet-typescript`.
 *
 * Dates. The API writes a date without a zone and means UTC (recorded on
 * staging, 2026-11-18: an answer that carries a `Z` and the read that
 * follows it show the same clock time). The generated schema parses a
 * date with `new Date`, which reads such a text in the machine's zone, so
 * the instant is wrong by the machine's offset. Here the date fields are
 * taken as text and read by `wire-instant.ts`.
 *
 * The three operations whose answers carry a date are declared again here
 * and run by the same runtime. Their descriptors are the generated ones,
 * copied because the client does not export them, with those fields
 * changed and nothing else. `compute-api.test.ts` holds the copies to the
 * generated operations: their input and failures by type, and the request
 * they send by sending the same input through both.
 *
 * Nothing else in the package tolerates an answer the spec does not
 * describe, and no other workaround for this lives anywhere else.
 */

/** A date field as it arrives: text, or `null`. `wire-instant.ts` reads it. */
const DateText = Schema.optional(Schema.NullOr(Schema.String));

const ScriptBody = Schema.Struct({
  ...EdgeScriptModel.fields,
  LastModified: DateText,
});

const ScriptPage = Schema.Struct({
  ...PaginationListModelOfEdgeScriptModel.fields,
  Items: Schema.optional(Schema.NullOr(Schema.Array(ScriptBody))),
});

const ReleaseBody = Schema.Struct({
  ...EdgeScriptReleaseModel.fields,
  DateReleased: DateText,
  DatePublished: DateText,
});

const ReleasePage = Schema.Struct({
  ...PaginationListModelOfEdgeScriptReleaseModel.fields,
  Items: Schema.optional(Schema.NullOr(Schema.Array(ReleaseBody))),
});

type AnyOperation = OperationDescriptor<ResponseSpec, ResponseSpec | undefined>;

type Operation<D extends AnyOperation> = (
  input: Schema.Schema.Type<NonNullable<D["input"]>>,
) => Effect.Effect<
  ResponseUnion<D["success"]>,
  BunnyClientError | OperationFailure<D["error"]>
>;

/** An error status the spec declares without content: the runtime hands over whatever body the API sent with it. */
const undeclared = { schema: Schema.Unknown, kind: "empty" } as const;

const SPEC_SERVER = "https://api.bunny.net";

const getScriptOperation = {
  name: "getEdgeScriptByIdEndpointGetEdgeScriptById" satisfies keyof BunnyComputeService,
  method: "GET",
  path: "/compute/script/{id}",
  baseUrl: SPEC_SERVER,
  security: securitySchemes.AccessKey,
  input: GetEdgeScriptByIdEndpointGetEdgeScriptByIdInput,
  success: { "200": { schema: ScriptBody, kind: "json" } },
  error: { "401": undeclared, "404": undeclared, "500": undeclared },
} as const satisfies AnyOperation;

const listScriptsOperation = {
  name: "listEdgeScriptsEndpointListEdgeScriptsByAccount" satisfies keyof BunnyComputeService,
  method: "GET",
  path: "/compute/script",
  baseUrl: SPEC_SERVER,
  security: securitySchemes.AccessKey,
  input: ListEdgeScriptsEndpointListEdgeScriptsByAccountInput,
  success: { "200": { schema: ScriptPage, kind: "json" } },
  error: { "401": undeclared, "500": undeclared },
} as const satisfies AnyOperation;

const listReleasesOperation = {
  name: "getEdgeScriptReleaseEndpointGetReleases" satisfies keyof BunnyComputeService,
  method: "GET",
  path: "/compute/script/{id}/releases",
  baseUrl: SPEC_SERVER,
  security: securitySchemes.AccessKey,
  input: GetEdgeScriptReleaseEndpointGetReleasesInput,
  success: { "200": { schema: ReleasePage, kind: "json" } },
  error: { "401": undeclared, "404": undeclared, "500": undeclared },
} as const satisfies AnyOperation;

export interface ComputeApiService {
  readonly getScript: Operation<typeof getScriptOperation>;
  readonly listScripts: Operation<typeof listScriptsOperation>;
  readonly listReleases: Operation<typeof listReleasesOperation>;
  readonly listSecrets: BunnyComputeService["listEdgeScriptSecretsEndpointListEdgeScriptSecrets"];
  readonly statistics: BunnyComputeService["edgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpoint"];
  readonly deleteScript: BunnyComputeService["deleteEdgeScriptEndpointDelete"];
  readonly deleteVariable: BunnyComputeService["deleteEdgeScriptVariableEndpointDeleteVariable"];
  readonly deleteSecret: BunnyComputeService["deleteEdgeScriptSecretEndpointDeleteSecret"];
}

/** The operations this package calls, by the name a failure reports them under. */
export const OPERATIONS = {
  getScript: getScriptOperation.name,
  listScripts: listScriptsOperation.name,
  listReleases: listReleasesOperation.name,
  listSecrets:
    "listEdgeScriptSecretsEndpointListEdgeScriptSecrets" satisfies keyof BunnyComputeService,
  statistics:
    "edgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpoint" satisfies keyof BunnyComputeService,
} as const;

/** Builds the service for one host, the way a generated client does. */
export const ComputeApi = {
  make: (
    options: ClientOptions = {},
  ): Effect.Effect<
    ComputeApiService,
    never,
    HttpClient.HttpClient | BunnyCredentials
  > =>
    Effect.gen(function* () {
      const generated = yield* BunnyCompute.make(options);
      const context: ClientContext = {
        http: yield* HttpClient.HttpClient,
        credentials: yield* BunnyCredentials,
        options,
      };
      return {
        getScript: (input) =>
          executeOperation(context, getScriptOperation, input),
        listScripts: (input) =>
          executeOperation(context, listScriptsOperation, input),
        listReleases: (input) =>
          executeOperation(context, listReleasesOperation, input),
        listSecrets:
          generated.listEdgeScriptSecretsEndpointListEdgeScriptSecrets,
        statistics:
          generated.edgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpoint,
        deleteScript: generated.deleteEdgeScriptEndpointDelete,
        deleteVariable:
          generated.deleteEdgeScriptVariableEndpointDeleteVariable,
        deleteSecret: generated.deleteEdgeScriptSecretEndpointDeleteSecret,
      };
    }),
};

/** The client as the adapters hold it: built on first use, with the account's credential. */
export type Compute<E> = Effect.Effect<ComputeApiService, E>;

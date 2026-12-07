import {
  BunnyCore,
  type BunnyCoreService,
  PullZonePublicIndexInput,
  PullZonePublicLoadFreeCertificateInput,
  PullZonePublicLoadFreeCertificateResponseStatus400,
  securitySchemes,
} from "@bunny.net/api-client-effect-core";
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
 * The core client as this context uses it. For a zone's hostnames: three
 * writes as the generated client has them, and two operations declared
 * again: reading a pull zone, with a narrower answer, and asking for a
 * certificate, with an answer that is read (see `loadFreeCertificateOperation`).
 * For a zone's origin and rules (`core-pull-zones.ts`): five operations
 * as the generated client has them, the whole-zone read among them, which
 * a deploy with assets is to trust (the owner's ruling, 2026-12-03). The
 * narrowed read stays what the hostnames are read with.
 *
 * The read is a WORKAROUND, to remove when a recorded pull-zone session
 * shows that real zones decode whole. The generated read decodes the whole pull
 * zone, some two hundred properties with twenty closed lists of numbers
 * among them, and refuses all of it when one is out of its list. A real
 * zone was (seen on staging by a read-only probe, 2026-11-18:
 * `EdgeScriptExecutionPhase: 3`, which the client accepts since core 1.4),
 * and with it went the hostnames, which is all this context reads. The
 * pull-zone session recorded since (staging and production, 2026-11-25) reads one zone on each,
 * and its fixture keeps shapes, not values: it does not say that every
 * zone's values are in the generated lists. So
 * the answer is declared here as its hostnames and nothing else; whatever
 * else a zone carries is not looked at. The rest of the descriptor is the
 * generated one, copied because the
 * client does not export it. `core-api.test.ts` holds the copy to the
 * generated operation: its input and failures by type, and the request it
 * sends by sending the same input through both.
 */

/** A hostname as it arrives. A field the API sends as `null` is one it left out. */
const absent = <A, I>(schema: Schema.Schema<A, I>) =>
  Schema.optional(Schema.NullOr(schema));

export const HostnameBody = Schema.Struct({
  Id: absent(Schema.Number),
  Value: absent(Schema.String),
  ForceSSL: absent(Schema.Boolean),
  IsSystemHostname: absent(Schema.Boolean),
  IsManagedHostname: absent(Schema.Boolean),
  HasCertificate: absent(Schema.Boolean),
  CertificateKeyType: absent(Schema.Number),
  CertificateProvisionType: absent(Schema.Number),
});

const ZoneBody = Schema.Struct({
  Hostnames: absent(Schema.Array(HostnameBody)),
});

/**
 * Whether two types are the same one: `true` or `false`, for a line that
 * holds a type of this context to the generated client's. Equality, and
 * not assignability both ways: a property that is optional on both sides
 * passes that when one side gains, loses or renames it.
 */
export type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

type AnyOperation = OperationDescriptor<ResponseSpec, ResponseSpec | undefined>;

type Operation<D extends AnyOperation> = (
  input: Schema.Schema.Type<NonNullable<D["input"]>>,
) => Effect.Effect<
  ResponseUnion<D["success"]>,
  BunnyClientError | OperationFailure<D["error"]>
>;

/** An error status the spec declares without content: the runtime hands over whatever body the API sent with it. */
const undeclared = { schema: Schema.Unknown, kind: "empty" } as const;

const readPullZoneOperation = {
  name: "pullZonePublicIndex" satisfies keyof BunnyCoreService,
  method: "GET",
  path: "/pullzone/{id}",
  baseUrl: "https://api.bunny.net",
  security: securitySchemes.AccessKey,
  input: PullZonePublicIndexInput,
  success: { "200": { schema: ZoneBody, kind: "json" } },
  error: { "401": undeclared, "404": undeclared, "500": undeclared },
} as const satisfies AnyOperation;

/**
 * The certificate request, declared again so that its answer is read.
 *
 * The generated operation declares its 200 as empty and does not look at
 * the body. That is the one success status of the four writes that can
 * carry one (the others answer 204), and a proxy answers 200 with a page
 * of its own for a request that never reached the API: unread, the page
 * would count as the API's yes. So the body is taken as text here and the
 * adapter decides. Everything else is the generated descriptor, copied
 * because the client does not export it; `core-api.test.ts` holds the copy
 * to the generated operation as it does for the read. It goes when the
 * generated operation reads the body of its 200.
 */
const loadFreeCertificateOperation = {
  name: "pullZonePublicLoadFreeCertificate" satisfies keyof BunnyCoreService,
  method: "GET",
  path: "/pullzone/loadFreeCertificate",
  baseUrl: "https://api.bunny.net",
  security: securitySchemes.AccessKey,
  input: PullZonePublicLoadFreeCertificateInput,
  success: { "200": { schema: Schema.String, kind: "text" } },
  error: {
    "400": {
      schema: PullZonePublicLoadFreeCertificateResponseStatus400,
      kind: "json",
    },
    "401": undeclared,
    "404": undeclared,
    "500": undeclared,
  },
} as const satisfies AnyOperation;

/** The generated operations this context calls, by the name the client gives them and a failure reports them under. */
export const OPERATIONS = {
  addHostname: "pullZonePublicAddHostname",
  removeHostname: "pullZonePublicRemoveHostname",
  setForceSsl: "pullZonePublicSetForceSSL",
  readZoneWhole: "pullZonePublicIndex",
  listZones: "pullZonePublicIndexAll",
  addZone: "pullZonePublicAdd",
  updateZone: "pullZonePublicUpdatePullZone",
  putEdgeRule: "pullZonePublicAddEdgeRule",
} as const satisfies Record<string, keyof BunnyCoreService>;

/** The certificate request, by the name a failure reports it under. */
export const LOAD_FREE_CERTIFICATE = loadFreeCertificateOperation.name;

export type CoreApiService = {
  readonly readPullZone: Operation<typeof readPullZoneOperation>;
  readonly loadFreeCertificate: Operation<typeof loadFreeCertificateOperation>;
} & {
  readonly [K in keyof typeof OPERATIONS]: BunnyCoreService[(typeof OPERATIONS)[K]];
};

/** The read this context calls, by the name a failure reports it under. */
export const READ_PULL_ZONE = readPullZoneOperation.name;

/** Builds the service for one host, the way a generated client does. */
export const CoreApi = {
  make: (
    options: ClientOptions = {},
  ): Effect.Effect<
    CoreApiService,
    never,
    HttpClient.HttpClient | BunnyCredentials
  > =>
    Effect.gen(function* () {
      const context: ClientContext = {
        http: yield* HttpClient.HttpClient,
        credentials: yield* BunnyCredentials,
        options,
      };
      const generated = yield* BunnyCore.make(options);
      return {
        readPullZone: (input) =>
          executeOperation(context, readPullZoneOperation, input),
        addHostname: generated[OPERATIONS.addHostname],
        removeHostname: generated[OPERATIONS.removeHostname],
        setForceSsl: generated[OPERATIONS.setForceSsl],
        readZoneWhole: generated[OPERATIONS.readZoneWhole],
        listZones: generated[OPERATIONS.listZones],
        addZone: generated[OPERATIONS.addZone],
        updateZone: generated[OPERATIONS.updateZone],
        putEdgeRule: generated[OPERATIONS.putEdgeRule],
        loadFreeCertificate: (input) =>
          executeOperation(context, loadFreeCertificateOperation, input),
      };
    }),
};

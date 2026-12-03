import {
  type BunnyCoreService,
  PullZonePublicIndexInput,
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
 * The core client as this context uses it: one operation, reading a pull
 * zone, declared again with a narrower answer.
 *
 * WORKAROUND, to remove when a recorded pull-zone session shows that real
 * zones decode whole. The generated operation decodes the whole pull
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

export interface CoreApiService {
  readonly readPullZone: Operation<typeof readPullZoneOperation>;
}

/** The operation this context calls, by the name a failure reports it under. */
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
      return {
        readPullZone: (input) =>
          executeOperation(context, readPullZoneOperation, input),
      };
    }),
};

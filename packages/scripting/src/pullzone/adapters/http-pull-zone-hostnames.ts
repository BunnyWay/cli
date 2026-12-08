import {
  ApiDrift,
  type CredentialFailure,
  doneOnAnySuccess,
  type RemoteFailure,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Either, Option, Schema } from "effect";
import {
  attachedTo,
  CertificateNotIssued,
  HostnameId,
  keyWithCode,
  PullZoneNotFound,
  provisionWithCode,
  spentHostname,
  systemFirst,
  type ZoneHostname,
} from "../domain/hostname.ts";
import type { PullZoneHostnamesService } from "../ports/pull-zone-hostnames.ts";
import {
  type CoreApiService,
  LOAD_FREE_CERTIFICATE,
  READ_PULL_ZONE,
} from "./core-api.ts";

/**
 * What a hostname cannot do without: an id and a name. Its flags and its
 * certificate types may be left out or `null`. A certificate type outside
 * the two lists is not one this context has a word for, and the zone is
 * then not read. The certificate and its key are named nowhere, so they
 * cannot reach the model.
 */
const absent = <A, I>(schema: Schema.Schema<A, I>) =>
  Schema.optional(Schema.NullOr(schema));

const WireHostname = Schema.Struct({
  Id: HostnameId,
  Value: Schema.String,
  ForceSSL: absent(Schema.Boolean),
  IsSystemHostname: absent(Schema.Boolean),
  IsManagedHostname: absent(Schema.Boolean),
  HasCertificate: absent(Schema.Boolean),
  CertificateKeyType: absent(Schema.Literal(0, 1)),
  CertificateProvisionType: absent(Schema.Literal(0, 1, 2, 3, 4)),
});

const WireZone = Schema.Struct({
  Hostnames: absent(Schema.Array(WireHostname)),
});

/**
 * **The one making of a `ZoneHostname` from a hostname as it arrives**,
 * for this adapter and for `core-pull-zones.ts`. A flag the API leaves
 * out is off, and a certificate type it leaves out is the first of its
 * list, which is what it sends for a hostname with no certificate.
 */
export const hostnameOf = (wire: typeof WireHostname.Type): ZoneHostname => ({
  id: wire.Id,
  name: wire.Value,
  system: wire.IsSystemHostname ?? false,
  managed: wire.IsManagedHostname ?? false,
  certified: wire.HasCertificate ?? false,
  certificateStated:
    wire.HasCertificate !== undefined && wire.HasCertificate !== null,
  forceSsl: wire.ForceSSL ?? false,
  provision: provisionWithCode(wire.CertificateProvisionType ?? 0),
  key: keyWithCode(wire.CertificateKeyType ?? 0),
});

/** What `--verbose` says of a certificate request's 200 that is refused. It quotes nothing of the body. */
const UNREAD_BODY = "the body under the declared 200 is neither empty nor JSON";

/** Whether a body is neither empty nor JSON: a proxy's page, or JSON cut short. */
const isText = (body: string | undefined): body is string => {
  if (body === undefined || body.trim() === "") return false;
  try {
    JSON.parse(body);
    return false;
  } catch {
    return true;
  }
};

/**
 * The certificate request's answer: the body of its declared 200, or
 * nothing for any other 2xx with an empty or JSON body, which is done as
 * for every write.
 */
const accepting = <E extends { readonly _tag: string }>(
  request: Effect.Effect<{ readonly value: string }, E>,
): Effect.Effect<string | undefined, E> =>
  Effect.matchEffect(request, {
    onSuccess: ({ value }) => Effect.succeed<string | undefined>(value),
    onFailure: (failure) =>
      Effect.as(doneOnAnySuccess(Effect.fail(failure)), undefined),
  });

/**
 * `PullZoneHostnames` over the core API.
 *
 * A write is done on any 2xx whose body is empty or JSON (recorded: 204
 * with an empty body for an add, a remove and force SSL turned off). An
 * error status is the API's refusal as it sent it, a 404 included: the
 * certificate request is keyed by the hostname alone, and a 404 on the
 * others does not say whether the zone or the hostname is missing.
 */
export const httpPullZoneHostnames = (
  core: Effect.Effect<CoreApiService, CredentialFailure>,
): PullZoneHostnamesService => {
  const list: PullZoneHostnamesService["list"] = (zone) =>
    Effect.gen(function* () {
      const api = yield* core;
      const answer = yield* withApiFailures(
        api.readPullZone({ path: { id: zone } }),
      );
      const read = yield* readAnswer(
        WireZone,
        READ_PULL_ZONE,
        answer.status,
      )(answer.value);
      return (read.Hostnames ?? []).map(hostnameOf).sort(systemFirst);
    }).pipe(
      Effect.catchIf(
        // A plain predicate, not a refinement: a refinement would take every rejection out of the channel.
        (failure: RemoteFailure): boolean =>
          failure._tag === "ApiRejected" && failure.status === 404,
        (failure) =>
          Effect.fail(
            new PullZoneNotFound({
              zone,
              ...(failure._tag === "ApiRejected" && failure.field !== undefined
                ? { field: failure.field }
                : {}),
            }),
          ),
      ),
    );
  return {
    list,
    add: (zone, name) =>
      Effect.gen(function* () {
        const api = yield* core;
        yield* doneOnAnySuccess(
          withApiFailures(
            api.addHostname({ path: { id: zone }, body: { Hostname: name } }),
          ),
        );
      }),
    remove: (removable) =>
      Effect.gen(function* () {
        const { attached } = spentHostname(removable);
        const api = yield* core;
        yield* doneOnAnySuccess(
          withApiFailures(
            api.removeHostname({
              path: { id: attached.zone },
              body: { Hostname: attached.name },
            }),
          ),
        );
      }),
    setForceSsl: (given, on) =>
      Effect.gen(function* () {
        const hostname = spentHostname(given);
        const api = yield* core;
        yield* doneOnAnySuccess(
          withApiFailures(
            api.setForceSsl({
              path: { id: hostname.zone },
              body: { Hostname: hostname.name, ForceSSL: on },
            }),
          ),
        );
      }),
    issueCertificate: (given) =>
      Effect.gen(function* () {
        const hostname = spentHostname(given);
        const api = yield* core;
        const accepted = yield* accepting(
          withApiFailures(
            api.loadFreeCertificate({ query: { hostname: hostname.name } }),
          ),
        );
        if (isText(accepted)) {
          // The failure a write gets for text under a status the spec does not declare, with a cause of this adapter's own: the body is not kept, and 200 is a status the spec declares here.
          return yield* Effect.fail(
            new ApiDrift({
              operation: LOAD_FREE_CERTIFICATE,
              status: 200,
              cause: UNREAD_BODY,
            }),
          );
        }
        // The endpoint can accept without a certificate landing on exactly this name (a wildcard elsewhere on the account), so the zone is what says. A zone that cannot be read says nothing, and the request was accepted.
        const after = yield* Effect.either(list(hostname.zone));
        if (Either.isLeft(after)) return;
        const certified = Option.exists(
          attachedTo(hostname.zone, after.right, hostname.name),
          ({ entry }) => entry.certified,
        );
        if (!certified) {
          return yield* Effect.fail(
            new CertificateNotIssued({ name: hostname.name }),
          );
        }
      }),
  };
};

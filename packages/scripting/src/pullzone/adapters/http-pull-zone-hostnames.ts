import {
  type CredentialFailure,
  type RemoteFailure,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Schema } from "effect";
import {
  HostnameId,
  keyWithCode,
  PullZoneNotFound,
  provisionWithCode,
  systemFirst,
  type ZoneHostname,
} from "../domain/hostname.ts";
import type { PullZoneHostnamesService } from "../ports/pull-zone-hostnames.ts";
import { type CoreApiService, READ_PULL_ZONE } from "./core-api.ts";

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

/** A flag the API leaves out is off, and a certificate type it leaves out is the first of its list, which is what it sends for a hostname with no certificate. */
const hostnameOf = (wire: typeof WireHostname.Type): ZoneHostname => ({
  id: wire.Id,
  name: wire.Value,
  system: wire.IsSystemHostname ?? false,
  managed: wire.IsManagedHostname ?? false,
  certified: wire.HasCertificate ?? false,
  forceSsl: wire.ForceSSL ?? false,
  provision: provisionWithCode(wire.CertificateProvisionType ?? 0),
  key: keyWithCode(wire.CertificateKeyType ?? 0),
});

/** `PullZoneHostnames` over the core API. */
export const httpPullZoneHostnames = (
  core: Effect.Effect<CoreApiService, CredentialFailure>,
): PullZoneHostnamesService => ({
  list: (zone) =>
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
        () => Effect.fail(new PullZoneNotFound({ zone })),
      ),
    ),
});

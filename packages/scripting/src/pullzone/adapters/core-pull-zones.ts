import type {
  EdgeRuleV2Model,
  PullZoneModel,
  PullZoneOriginType,
} from "@bunny.net/api-client-effect-core";
import type { Same } from "@bunny.net/effect-kit";
import {
  type CredentialFailure,
  doneOnAnySuccess,
  type RemoteFailure,
  untracedBodies,
  withApiFailures,
  withoutAnswerBodies,
} from "@bunny.net/effect-kit/api";
import { Effect, Either, Option } from "effect";
import {
  HostnameId,
  PullZoneNotFound,
  systemHostnameAmong,
  type ZoneHostname,
} from "../domain/hostname.ts";
import {
  named,
  type PullZone,
  type PullZoneFacts,
  pullZoneFrom,
  STORAGE_ORIGIN_TYPE,
} from "../domain/pull-zone.ts";
import {
  type RuleStep,
  ruleToPut,
  type StatedAction,
  type StatedRule,
  type StatedTrigger,
} from "../domain/script-rule.ts";
import type { PullZonesService } from "../ports/pull-zones.ts";
import type { CoreApiService } from "./core-api.ts";
import { hostnameOf } from "./http-pull-zone-hostnames.ts";

/** What this adapter reads of a pull zone as the generated client decoded it. No key, no origin address and no code is among them: nothing here names them, so none can reach the model. */
type ReadOfZone = Pick<
  typeof PullZoneModel.Type,
  "Id" | "Name" | "OriginType" | "StorageZoneId" | "Hostnames" | "EdgeRules"
>;

type ReadOfHostname = NonNullable<ReadOfZone["Hostnames"]>[number];

/**
 * The domain's codes, each held to the generated client's list it belongs
 * to: a code the client stops admitting does not compile here. The origin
 * type is what `add` and `serveFrom` send; the rule's codes are checked
 * through `ruleToPut`, whose rule must be one the generated client sends.
 */
const STORAGE_ORIGIN: typeof PullZoneOriginType.Type = STORAGE_ORIGIN_TYPE;
const sentRule = (step: RuleStep): typeof EdgeRuleV2Model.Type =>
  ruleToPut(step);

/** A rule the generated client decoded is a rule as the domain reads one: the same keys, each no looser. */
const statedRules = (
  rules: ReadOfZone["EdgeRules"],
): ReadonlyArray<StatedRule> => rules ?? [];

/** A rule, a trigger and an extra action as the generated client decodes them on a zone, and as it sends them. */
type ReadRule = NonNullable<ReadOfZone["EdgeRules"]>[number];
type ReadTrigger = NonNullable<ReadRule["Triggers"]>[number];
type ReadAction = NonNullable<ReadRule["ExtraActions"]>[number];
type SentRule = typeof EdgeRuleV2Model.Type;
type SentTrigger = NonNullable<SentRule["Triggers"]>[number];
type SentAction = NonNullable<SentRule["ExtraActions"]>[number];

/**
 * The keys of the domain's stated rule, trigger and extra action, each
 * held by name to the keys the generated client has both in what it reads
 * and in what it sends. Every key on either side is optional, so the
 * assignments above pass when the client renames one or the domain adds
 * one: these three lines do not. `OrderIndex` is the one key of the
 * client's rule the domain leaves out.
 */
true satisfies Same<
  keyof StatedRule,
  Exclude<keyof ReadRule & keyof SentRule, "OrderIndex">
>;
true satisfies Same<keyof StatedTrigger, keyof ReadTrigger & keyof SentTrigger>;
true satisfies Same<keyof StatedAction, keyof ReadAction & keyof SentAction>;

/**
 * The zone's system hostname, the first of its hostnames marked as the
 * system one (`systemHostnameAmong`, the domain's pick): made by the
 * hostnames adapter's own function, from the fields that function reads
 * and no other. A hostname with no id or no name is none.
 */
const systemHostnameOf = (
  hostnames: ReadonlyArray<ReadOfHostname>,
): Option.Option<ZoneHostname> => {
  // The domain's pick, on the mark alone: what the picked entry lacks is judged after.
  const system = Option.getOrUndefined(
    systemHostnameAmong(
      hostnames.map((wire) => ({
        system: wire.IsSystemHostname === true,
        wire,
      })),
    ),
  )?.wire;
  if (system === undefined || system.Id === undefined) return Option.none();
  if (system.Value === undefined || system.Value === null) {
    return Option.none();
  }
  if (system.Value === "") return Option.none();
  return Option.some(
    hostnameOf({
      Id: HostnameId.make(system.Id),
      Value: system.Value,
      ForceSSL: system.ForceSSL,
      IsSystemHostname: system.IsSystemHostname,
      IsManagedHostname: system.IsManagedHostname,
      HasCertificate: system.HasCertificate,
      CertificateKeyType: system.CertificateKeyType,
      CertificateProvisionType: system.CertificateProvisionType,
    }),
  );
};

/** What an answer states of a zone, for the domain to read. A field the API sends as `null` is one it left out. */
const factsOf = (wire: ReadOfZone): PullZoneFacts => ({
  id: wire.Id,
  name: wire.Name ?? undefined,
  originType: wire.OriginType,
  storageZoneId: wire.StorageZoneId,
  hostname: systemHostnameOf(wire.Hostnames ?? []),
  rules: statedRules(wire.EdgeRules),
});

/**
 * `PullZones` over the core API.
 *
 * **Every answer here can be a whole pull zone**, or a list of them: its
 * security key, its signing keys, its origin's address and every rule
 * with its parameters. Redaction by name cannot be trusted with that, so
 * each of the five requests is made under `untracedBodies` (`--verbose`
 * shows its two lines and no body), and each operation's failures go
 * through `withoutAnswerBodies` last (no failure holds a body or quotes
 * one). The two writes whose 201 the spec types empty are covered too:
 * the trace would print whatever came with them. The adapter keeps of an
 * answer what the model holds.
 *
 * The three writes are done on any 2xx whose body is empty or JSON
 * (`doneOnAnySuccess`): an update answered with a zone the client cannot
 * decode has happened all the same, and is not reported as one that did
 * not.
 *
 * `add` and `serveFrom` send the origin type beside the storage zone's
 * id, since a zone serves from storage only when both say so, and send
 * neither `EdgeScriptId` nor `MiddlewareScriptId`: what the API does with
 * those on a zone moved away from a script is not known.
 *
 * The list is asked with `search` alone: no page and no page size, so the
 * API's own first page is what is searched, and never
 * `includeCertificate`, on the list or on the read. What the API's search
 * matches is not known, so the whole-name find is the domain's (`named`).
 */
export const corePullZones = (
  core: Effect.Effect<CoreApiService, CredentialFailure>,
): PullZonesService => ({
  byId: (id, script) =>
    withoutAnswerBodies(
      Effect.gen(function* () {
        const api = yield* core;
        const answer = yield* untracedBodies(
          withApiFailures(api.readZoneWhole({ path: { id } })),
        );
        return yield* pullZoneFrom(factsOf(answer.value), script);
      }).pipe(
        Effect.catchIf(
          // A plain predicate, not a refinement: a refinement would take every rejection out of the channel.
          (failure): boolean =>
            failure._tag === "ApiRejected" && failure.status === 404,
          (failure) =>
            Effect.fail(
              new PullZoneNotFound({
                zone: id,
                ...(failure._tag === "ApiRejected" &&
                failure.field !== undefined
                  ? { field: failure.field }
                  : {}),
              }),
            ),
        ),
      ),
    ),

  byName: (name, script) =>
    withoutAnswerBodies(
      Effect.gen(function* () {
        const api = yield* core;
        const answer = yield* untracedBodies(
          withApiFailures(api.listZones({ query: { search: name } })),
        );
        const found = named(
          answer.value.map((zone) => ({
            name: zone.Name ?? undefined,
            facts: factsOf(zone),
          })),
          name,
        );
        const zones: PullZone[] = [];
        for (const { facts } of found) {
          const read = pullZoneFrom(facts, script);
          if (Either.isLeft(read)) return yield* Effect.fail(read.left);
          zones.push(read.right);
        }
        return zones;
      }),
    ),

  add: ({ name, storageZoneId }) =>
    written(
      Effect.flatMap(core, (api) =>
        api
          .addZone({
            body: {
              Name: name,
              OriginType: STORAGE_ORIGIN,
              StorageZoneId: storageZoneId,
            },
          })
          .pipe(withApiFailures),
      ),
    ),

  serveFrom: (id, storageZoneId) =>
    written(
      Effect.flatMap(core, (api) =>
        api
          .updateZone({
            path: { id },
            body: { OriginType: STORAGE_ORIGIN, StorageZoneId: storageZoneId },
          })
          .pipe(withApiFailures),
      ),
    ),

  putRule: (id, step) =>
    written(
      Effect.flatMap(core, (api) =>
        api
          .putEdgeRule({
            path: { pullZoneId: id },
            body: sentRule(step),
          })
          .pipe(withApiFailures),
      ),
    ),
});

/** One write: its bodies left out of the trace, done on any success the API sends, and no failure of it holding a body. In that order: `withoutAnswerBodies` removes what `doneOnAnySuccess` reads. */
const written = (
  request: Effect.Effect<unknown, RemoteFailure>,
): Effect.Effect<void, RemoteFailure> =>
  withoutAnswerBodies(doneOnAnySuccess(untracedBodies(request)));

import { Progress } from "@bunny.net/effect-kit";
import { Effect, Either, Layer, Option } from "effect";
import { type Clients, clientsLayer } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import {
  BUNNY_NAMESERVERS,
  expectedNameservers,
} from "@/core/dns-nameservers.ts";
import { RECORD_TYPES, recordTypeLabel } from "@/core/dns-record-types.ts";
import {
  type SharedFailure,
  sharedErrors,
} from "@/core/effect/api-failures.ts";
import { messageOf } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsRefused,
  BunnyDnsUnavailable,
  type DnsRecordOutcome,
  DnsZoneLinkFailed,
  type FoundDnsZone,
} from "@/core/hostnames/bunny-dns.ts";
import {
  addRecord,
  addZone,
  type DnsRecordModel,
  type DnsZoneModel,
  deleteRecord,
  findZoneByDomain,
  getZone,
  listZones,
  updateRecord,
} from "./api.ts";
import { delegationOf } from "./delegation.ts";
import { autoLinkZone } from "./select.ts";

/** Lowercase and drop a trailing dot for comparison. */
const normalize = (value: string): string =>
  value.trim().toLowerCase().replace(/\.$/, "");

/** Record types that decide where HTTP traffic for a name goes; MX, TXT, NS and friends coexist with a pull zone route. */
const ROUTING_TYPES: ReadonlySet<number | undefined> = new Set([
  RECORD_TYPES.A,
  RECORD_TYPES.AAAA,
  RECORD_TYPES.CNAME,
  RECORD_TYPES.REDIRECT,
  RECORD_TYPES.FLATTEN,
  RECORD_TYPES.PULLZONE,
  RECORD_TYPES.SCRIPT,
  RECORD_TYPES.SVCB,
  RECORD_TYPES.HTTPS,
]);

/** What the service keeps of a found zone beside what it hands out: the record name within it ("" for the apex) and the routing record already there. */
interface ZoneMatch {
  readonly recordName: string;
  readonly existing: DnsRecordModel | undefined;
}

/** The record name of `hostname` within `domain`. */
const recordNameIn = (hostname: string, domain: string): string => {
  const host = normalize(hostname);
  const zone = normalize(domain);
  return host === zone ? "" : host.slice(0, -zone.length - 1);
};

/** True when the record is live and points at this pull zone; PullZone records carry the zone ID in LinkName. */
const routesHere = (record: DnsRecordModel, pullZoneId: number): boolean =>
  record.Type === RECORD_TYPES.PULLZONE &&
  !record.Disabled &&
  Number(record.LinkName) === pullZoneId;

/** A request failure a confirmed write reports: an unreachable API keeps its old sentence, a catalogue miss is a bug. */
const asWrite = <A, R>(
  effect: Effect.Effect<
    A,
    SharedFailure | CatalogueInputError | BunnyDnsRefused,
    R
  >,
) =>
  Effect.catchTags(effect, {
    CatalogueInputError: (failure) => Effect.die(failure),
    ApiUnreachable: (failure) =>
      Effect.fail(new BunnyDnsFailed({ code: failure.code ?? "unknown" })),
  });

/** The longest suffix of `hostname` (never the bare TLD) already delegated to bunny's nameservers. */
const findDelegatedCandidate = (hostname: string) =>
  Effect.gen(function* () {
    const labels = normalize(hostname).replace(/^\*\./, "").split(".");
    const candidates = labels
      .map((_, i) => labels.slice(i).join("."))
      .filter((name) => name.split(".").length >= 2);
    const checks = yield* Effect.all(
      candidates.map((name) => delegationOf(name, BUNNY_NAMESERVERS)),
      { concurrency: "unbounded" },
    );
    const index = checks.findIndex((check) => check.status === "bunny");
    return Option.fromNullable(index === -1 ? undefined : candidates[index]);
  });

/** Bunny DNS over the DNS family's API calls, asking and printing on the terminal services. */
const bunnyDnsOverClients = Layer.effect(
  BunnyDns,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      Clients | Prompt | Output | Progress
    >();
    const matches = new WeakMap<FoundDnsZone, ZoneMatch>();
    const found = (zone: FoundDnsZone, match: ZoneMatch): FoundDnsZone => {
      matches.set(zone, match);
      return zone;
    };

    /** Read the zone back and refuse unless a record at the name routes to the pull zone; the API accepts some writes it ignores. */
    const assertRoutesHere = (
      zone: FoundDnsZone,
      recordName: string,
      hostname: string,
      pullZoneId: number,
    ) =>
      Effect.gen(function* () {
        const read = yield* getZone(zone.id);
        const ok = (read.Records ?? []).some(
          (record) =>
            normalize(record.Name ?? "") === recordName &&
            routesHere(record, pullZoneId),
        );
        if (!ok) {
          return yield* new BunnyDnsRefused({
            message: `Bunny DNS accepted the change, but ${hostname} still doesn't point at pull zone ${pullZoneId}.`,
            hint: `Add it manually: bunny dns records add ${zone.domain} '${recordName || "@"}' PullZone --pull-zone ${pullZoneId}`,
          });
        }
      });

    const pullZoneRecord = (name: string, pullZoneId: number) => ({
      Type: RECORD_TYPES.PULLZONE,
      Name: name,
      PullZoneId: pullZoneId,
    });

    /** The update endpoint ignores Type changes, so another type is replaced: add, verify, then delete, so a failure never leaves the name unrouted. */
    const repoint = (
      zone: FoundDnsZone,
      recordName: string,
      existing: DnsRecordModel & { readonly Id: number },
      hostname: string,
      pullZoneId: number,
    ) =>
      Progress.step("Updating DNS record...")(
        Effect.gen(function* () {
          if (existing.Type === RECORD_TYPES.PULLZONE) {
            yield* updateRecord(
              zone.id,
              existing.Id,
              pullZoneRecord(recordName, pullZoneId),
            );
            return yield* assertRoutesHere(
              zone,
              recordName,
              hostname,
              pullZoneId,
            );
          }
          yield* addRecord(zone.id, pullZoneRecord(recordName, pullZoneId));
          yield* assertRoutesHere(zone, recordName, hostname, pullZoneId);
          const deleted = yield* Effect.either(
            deleteRecord(zone.id, existing.Id),
          );
          if (Either.isRight(deleted)) return;
          // A lost DELETE response is fine; only an old record that is still listed fails the repoint.
          const read = yield* getZone(zone.id);
          if (!(read.Records ?? []).some((record) => record.Id === existing.Id))
            return;
          const reason =
            deleted.left._tag === "CatalogueInputError"
              ? deleted.left.message
              : messageOf(sharedErrors, deleted.left);
          return yield* new BunnyDnsRefused({
            message: `Added a PullZone record for ${hostname}, but couldn't remove the old ${recordTypeLabel(existing.Type)} record: ${reason}`,
            hint: `Remove it with: bunny dns records remove ${zone.domain} ${existing.Id} --force`,
          });
        }),
      );

    return {
      findZone: (hostname) =>
        Effect.gen(function* () {
          const host = normalize(hostname);
          let best: DnsZoneModel | undefined;
          for (const zone of yield* listZones) {
            const domain = normalize(zone.Domain ?? "");
            if (!domain || !zone.Id) continue;
            if (host !== domain && !host.endsWith(`.${domain}`)) continue;
            if (!best || domain.length > normalize(best.Domain ?? "").length)
              best = zone;
          }
          if (!best?.Id) return Option.none<FoundDnsZone>();
          const domain = best.Domain ?? "";
          const recordName = recordNameIn(hostname, domain);
          // The list endpoint omits records: the full zone has them.
          const zone = yield* getZone(best.Id);
          const existing = (zone.Records ?? []).find(
            (record) =>
              ROUTING_TYPES.has(record.Type) &&
              normalize(record.Name ?? "") === recordName,
          );
          // The live registrar delegation; NameserversDetected defaults to true on a fresh zone.
          const nameservers = expectedNameservers(zone);
          const { status } = yield* delegationOf(domain, nameservers);
          return Option.some(
            found(
              {
                id: best.Id,
                domain,
                delegated: status === "bunny",
                nameservers: [...nameservers],
              },
              { recordName, existing },
            ),
          );
        }).pipe(
          Effect.catchAll((failure) =>
            Effect.fail(
              new BunnyDnsUnavailable({
                reason:
                  failure._tag === "CatalogueInputError"
                    ? failure.message
                    : messageOf(sharedErrors, failure),
              }),
            ),
          ),
          Effect.provide(context),
        ),

      findDelegatedCandidate,

      offerZone: ({ hostname, domain }) =>
        Effect.gen(function* () {
          const output = yield* Output;
          const prompt = yield* Prompt;
          yield* output.log();
          yield* output.info(
            `${domain} already uses bunny.net's nameservers, but there's no Bunny DNS zone for it yet.`,
          );
          const create = yield* prompt.offer({
            message: `Create a Bunny DNS zone for ${domain}?`,
            initial: true,
          });
          if (!create) {
            yield* output.dim(
              `  Create it later with: bunny dns zones create ${domain}`,
            );
            return Option.none<FoundDnsZone>();
          }
          const created = yield* Progress.step("Creating DNS zone...")(
            Effect.zipRight(addZone(domain), findZoneByDomain(domain)),
          );
          // The create response has no body, so the zone is looked up for its ID.
          if (created?.Id == null) {
            return yield* new BunnyDnsRefused({
              message: `Created DNS zone ${domain}, but couldn't look it up afterwards.`,
              hint: `Check it with: bunny dns zones show ${domain}`,
            });
          }
          yield* output.success(
            `Created DNS zone ${domain} (ID: ${created.Id}).`,
          );
          return Option.some(
            found(
              {
                id: created.Id,
                domain,
                delegated: true,
                nameservers: [...BUNNY_NAMESERVERS],
              },
              {
                recordName: recordNameIn(hostname, domain),
                existing: undefined,
              },
            ),
          );
        }).pipe(asWrite, Effect.provide(context)),

      offerRecord: ({ hostname, pullZone, zone }) =>
        Effect.gen(function* () {
          const match = matches.get(zone);
          if (match === undefined) {
            return yield* Effect.dieMessage(
              "offerRecord was given a zone this service did not find",
            );
          }
          const { recordName, existing } = match;
          const output = yield* Output;
          const prompt = yield* Prompt;

          if (existing && routesHere(existing, pullZone)) {
            yield* output.success(
              `${hostname} already routes here via Bunny DNS.`,
            );
            return "exists" as DnsRecordOutcome;
          }

          yield* output.log();

          if (!existing) {
            yield* output.success(`Found ${zone.domain} in your Bunny DNS.`);
            const point = yield* prompt.offer({
              message: `Point ${hostname} at this pull zone now?`,
              initial: true,
            });
            if (!point) return "declined" as DnsRecordOutcome;
            yield* Progress.step("Adding DNS record...")(
              addRecord(zone.id, pullZoneRecord(recordName, pullZone)),
            );
            yield* assertRoutesHere(zone, recordName, hostname, pullZone);
            yield* output.success(`Pointed ${hostname} here via Bunny DNS.`);
            return "created" as DnsRecordOutcome;
          }

          const isBunnyRoute =
            existing.Type === RECORD_TYPES.PULLZONE ||
            existing.Type === RECORD_TYPES.SCRIPT;
          const detail = isBunnyRoute
            ? "points at another bunny resource"
            : `has a ${recordTypeLabel(existing.Type)} record`;
          yield* output.warn(
            `${hostname} already ${detail} in your Bunny DNS (${zone.domain}).`,
          );
          const repointIt = yield* prompt.offer({
            message: "Repoint it at this pull zone?",
            initial: false,
          });
          if (!repointIt) return "declined" as DnsRecordOutcome;
          if (existing.Id == null) {
            return yield* new BunnyDnsRefused({
              message: `DNS record for "${hostname}" has no ID — cannot repoint it.`,
              hint: "Update the record manually in the Bunny DNS dashboard.",
            });
          }
          yield* repoint(
            zone,
            recordName,
            { ...existing, Id: existing.Id },
            hostname,
            pullZone,
          );
          yield* output.success(`Repointed ${hostname} here via Bunny DNS.`);
          return "updated" as DnsRecordOutcome;
        }).pipe(asWrite, Effect.provide(context)),

      linkDirectory: (zone) =>
        autoLinkZone({ id: zone.id, domain: zone.domain }).pipe(
          Effect.catchAllDefect((defect) => {
            const code =
              typeof defect === "object" && defect !== null
                ? Reflect.get(defect, "code")
                : undefined;
            // A file that cannot be written has a code; anything else is a bug.
            return typeof code === "string"
              ? Effect.fail(
                  new DnsZoneLinkFailed({ domain: zone.domain, code }),
                )
              : Effect.die(defect);
          }),
          Effect.provide(context),
        ),
    };
  }),
);

/** The live Bunny DNS service for the custom-domain flow, with its own API clients. */
export const bunnyDnsLive = Layer.provide(bunnyDnsOverClients, clientsLayer);

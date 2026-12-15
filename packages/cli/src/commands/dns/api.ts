import {
  createCoreClient,
  type DnsDiscoveredRecord,
  type DnsRecordScanJob,
  DnsRecordScanStatus,
} from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/generated/core.d.ts";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { UserError } from "@/core/errors.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { refuse } from "./effect.ts";

export type DnsZoneModel = components["schemas"]["DnsZoneModel"];
export type DnsRecordModel = components["schemas"]["DnsRecordModel"];
export type AddDnsRecordModel = components["schemas"]["AddDnsRecordModel"];
export type UpdateDnsRecordModel =
  components["schemas"]["UpdateDnsRecordModel"];
export type UpdateDnsZoneModel = components["schemas"]["UpdateDnsZoneModel"];
export type DnsSecDsRecordModel = components["schemas"]["DnsSecDsRecordModel"];
export type DnsZoneStatisticsModel =
  components["schemas"]["DnsZoneStatisticsModel"];
export type { DnsDiscoveredRecord } from "@bunny.net/openapi-client";

interface ZonePage {
  readonly Items?: ReadonlyArray<DnsZoneModel> | null;
  readonly HasMoreItems?: boolean;
}

/** One page of the account's zones, optionally filtered by a search term. */
const zonePage = (query: { page?: number; perPage: number; search?: string }) =>
  Effect.map(
    call("dns.zone.list", { query }),
    (value) => (value ?? {}) as ZonePage,
  );

/** Every DNS zone on the account, sorted by domain. */
export const listZones = Effect.gen(function* () {
  const zones: DnsZoneModel[] = [];
  for (let page = 1; ; page++) {
    const data = yield* zonePage({ page, perPage: 1000 });
    zones.push(...(data.Items ?? []));
    if (!data.HasMoreItems) break;
  }
  return zones.sort((a, b) => (a.Domain ?? "").localeCompare(b.Domain ?? ""));
});

/** One zone, its records included. */
export const getZone = (id: number) =>
  Effect.map(
    call("dns.zone.get", { path: { id } }),
    (value) => value as DnsZoneModel,
  );

/** The zone whose domain is exactly `domain`, if the account holds one. */
export const findZoneByDomain = (domain: string) =>
  Effect.map(zonePage({ search: domain, perPage: 1000 }), (data) =>
    (data.Items ?? []).find(
      (zone) => (zone.Domain ?? "").toLowerCase() === domain.toLowerCase(),
    ),
  );

/** A zone by numeric ID or by domain name. */
export const resolveZone = (domainOrId: string) =>
  Effect.gen(function* () {
    const ref = domainOrId.trim();
    if (!ref) return yield* refuse("A domain or zone ID is required.");
    if (/^\d+$/.test(ref)) return yield* getZone(Number(ref));
    const match = yield* findZoneByDomain(ref);
    if (match?.Id == null) {
      return yield* refuse(
        `No DNS zone found for "${domainOrId}".`,
        'Run "bunny dns zones list" to see your zones.',
      );
    }
    return yield* getZone(match.Id);
  });

export const addZone = (domain: string) =>
  Effect.asVoid(call("dns.zone.add", { body: { Domain: domain } }));

export const updateZone = (id: number, body: UpdateDnsZoneModel) =>
  Effect.map(
    call("dns.zone.update", { path: { id }, body }),
    (value) => value as DnsZoneModel,
  );

export const deleteZone = (id: number) =>
  Effect.asVoid(call("dns.zone.delete", { path: { id } }));

/** The zone as a BIND zone file. */
export const exportZone = (id: number) =>
  Effect.map(call("dns.zone.export", { path: { id } }), (value) =>
    typeof value === "string"
      ? value
      : value instanceof ArrayBuffer
        ? new TextDecoder().decode(value)
        : value instanceof Uint8Array
          ? new TextDecoder().decode(value)
          : "",
  );

export const zoneStatistics = (
  id: number,
  query: { dateFrom?: Date; dateTo?: Date },
) =>
  Effect.map(
    call("dns.zone.statistics", { path: { id }, query }),
    (value) => (value ?? {}) as DnsZoneStatisticsModel,
  );

export const enableDnssec = (id: number) =>
  Effect.map(
    call("dns.zone.dnssec-enable", { path: { id } }),
    (value) => value as DnsSecDsRecordModel | undefined,
  );

export const disableDnssec = (id: number) =>
  Effect.asVoid(call("dns.zone.dnssec-disable", { path: { id } }));

export const addRecord = (zoneId: number, body: AddDnsRecordModel) =>
  Effect.map(
    call("dns.record.add", { path: { zoneId }, body }),
    (value) => value as DnsRecordModel | undefined,
  );

export const updateRecord = (
  zoneId: number,
  id: number,
  body: UpdateDnsRecordModel,
) => Effect.asVoid(call("dns.record.update", { path: { zoneId, id }, body }));

export const deleteRecord = (zoneId: number, id: number) =>
  Effect.asVoid(call("dns.record.delete", { path: { zoneId, id } }));

type Account = Pick<GlobalArgs, "profile" | "apiKey" | "verbose">;

// The Effect client's scan model drops Flags and Tag, and its import takes no body: both stay on the old client.
const legacyClient = (account: Account) =>
  createCoreClient(
    clientOptions(
      resolveConfig(account.profile, account.apiKey, account.verbose),
      account.verbose,
    ),
  );

/** Trigger the server-side scan for a zone's pre-existing records and poll until it finishes. */
export const scanZoneRecords = (
  account: Account,
  zoneId: number,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
) =>
  fromLegacy(async (): Promise<DnsDiscoveredRecord[]> => {
    const client = legacyClient(account);
    const { timeoutMs = 45000, intervalMs = 1500 } = opts;
    // Remember the prior job so a fresh result is identifiable even if the trigger omits a JobId.
    let priorJobId: string | undefined;
    try {
      const { data } = await client.GET("/dnszone/{zoneId}/records/scan", {
        params: { path: { zoneId } },
      });
      priorJobId = (data as DnsRecordScanJob | undefined)?.JobId ?? undefined;
    } catch {}

    const { data: trigger } = await client.POST("/dnszone/records/scan", {
      body: { ZoneId: zoneId },
    });
    const jobId = trigger?.JobId;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { data: raw } = await client.GET("/dnszone/{zoneId}/records/scan", {
        params: { path: { zoneId } },
      });
      const data = raw as DnsRecordScanJob | undefined;
      const isOurJob = jobId
        ? data?.JobId === jobId
        : data?.JobId != null && data.JobId !== priorJobId;
      if (data && isOurJob) {
        if (data.Status === DnsRecordScanStatus.Completed)
          return data.Records ?? [];
        if (data.Status === DnsRecordScanStatus.Failed) {
          throw new UserError(
            `DNS record scan failed for zone ${zoneId}.`,
            data.Error ?? undefined,
          );
        }
      }
      if (Date.now() > deadline) {
        throw new UserError(
          "Timed out waiting for the DNS record scan to finish.",
          'Try again, or import records manually with "bunny dns records import".',
        );
      }
      await Bun.sleep(intervalMs);
    }
  });

export interface ImportResult {
  readonly RecordsSuccessful?: number;
  readonly RecordsFailed?: number;
  readonly RecordsSkipped?: number;
}

/** Send a BIND zone file's text to the import endpoint, which takes it raw. */
export const importZoneText = (
  account: Account,
  zoneId: number,
  contents: string,
) =>
  fromLegacy(async (): Promise<ImportResult> => {
    const { data } = await legacyClient(account).POST(
      "/dnszone/{zoneId}/import",
      {
        params: { path: { zoneId } },
        body: contents as never,
        bodySerializer: (body: string) => body,
        headers: { "Content-Type": "text/plain" },
      } as never,
    );
    return (data ?? {}) as ImportResult;
  });

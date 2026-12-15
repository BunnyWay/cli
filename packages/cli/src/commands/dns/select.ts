import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import {
  type DnsRecordModel,
  type DnsZoneModel,
  getZone,
  listZones,
  resolveZone,
} from "./api.ts";
import { DNS_MANIFEST, type DnsManifest } from "./constants.ts";
import { refuse } from "./effect.ts";
import {
  formatRecordValue,
  recordName,
  recordTypeLabel,
} from "./record-types.ts";

/** The directory's linked zone, if any. */
export const linkedZone = Effect.sync(() =>
  loadManifest<DnsManifest>(DNS_MANIFEST),
);

/** Write `.bunny/dns.json` and say so. */
export const writeZoneLink = (id: number, domain: string | undefined) =>
  Effect.gen(function* () {
    yield* Effect.sync(() =>
      saveManifest<DnsManifest>(DNS_MANIFEST, { id, domain }),
    );
    const output = yield* Output;
    yield* output.success(`Linked this directory to DNS zone ${domain ?? id}.`);
  });

/**
 * Link the directory to a zone found during another flow: silent when nothing
 * is linked, asks before replacing a different zone, nothing when already linked.
 */
export const autoLinkZone = (zone: { id: number; domain?: string }) =>
  Effect.gen(function* () {
    const existing = yield* linkedZone;
    if (existing.id === zone.id) return;
    if (existing.id) {
      const prompt = yield* Prompt;
      const relink = yield* prompt.offer({
        message: `This directory is linked to DNS zone ${existing.domain ?? existing.id}. Relink to ${zone.domain ?? zone.id}?`,
      });
      if (!relink) return;
    }
    yield* writeZoneLink(zone.id, zone.domain);
  });

export interface ZoneSelection {
  readonly output: OutputFormat;
  /** Offer to link the directory when the zone came from the picker. */
  readonly offerLink?: boolean;
  /** Always pick, even when the directory is linked. */
  readonly ignoreManifest?: boolean;
}

/** A zone by name or ID, else the linked zone, else picked from the account's zones; never asks when nobody can answer. */
export const selectZone = (ref: string | undefined, opts: ZoneSelection) =>
  Effect.gen(function* () {
    if (ref) return yield* Progress.step("Resolving zone...")(resolveZone(ref));

    const output = yield* Output;
    if (!opts.ignoreManifest) {
      const manifest = yield* linkedZone;
      if (manifest.id) {
        const zone = yield* Progress.step("Loading linked zone...")(
          getZone(manifest.id),
        );
        yield* output.dim(`Using linked zone ${zone.Domain}.`);
        return zone;
      }
    }

    const interactivity = yield* Interactivity;
    if (!(yield* interactivity.canPrompt(opts.output))) {
      return yield* refuse(
        "A zone is required.",
        "Pass a domain (e.g. example.com) or link one with `bunny dns zones link`.",
      );
    }

    const zones = yield* Progress.step("Fetching zones...")(listZones);
    if (zones.length === 0) {
      return yield* refuse(
        "No DNS zones found.",
        'Create one with "bunny dns zones create <domain>".',
      );
    }

    const prompt = yield* Prompt;
    const id = yield* prompt.select({
      message: "Zone:",
      choices: zones
        .filter((zone) => zone.Id != null)
        .map((zone) => ({
          title: zone.Domain ?? "",
          value: zone.Id as number,
        })),
    });
    const zone = yield* Progress.step("Loading zone...")(getZone(id));

    if (opts.offerLink && zone.Id != null) {
      const link = yield* prompt.offer({
        message: `Link this directory to ${zone.Domain}?`,
      });
      if (link) yield* writeZoneLink(zone.Id, zone.Domain ?? undefined);
    }
    return zone;
  });

/** The record with `id`, or one picked from the zone; never asks when nobody can answer. */
export const selectRecord = (
  zone: DnsZoneModel,
  id: number | undefined,
  action: string,
  output: OutputFormat,
) =>
  Effect.gen(function* () {
    const records = zone.Records ?? [];
    if (id !== undefined) {
      const match = records.find((record) => record.Id === id);
      if (!match)
        return yield* refuse(`Record ${id} not found in ${zone.Domain}.`);
      return match;
    }
    if (records.length === 0) {
      return yield* refuse(`No records in ${zone.Domain}.`);
    }
    const interactivity = yield* Interactivity;
    if (!(yield* interactivity.canPrompt(output))) {
      return yield* refuse(
        "A record ID is required.",
        `Find IDs with \`bunny dns records list ${zone.Domain}\`.`,
      );
    }
    const prompt = yield* Prompt;
    return yield* prompt.select<DnsRecordModel>({
      message: `Record to ${action}:`,
      choices: records.map((record) => ({
        title: `${recordTypeLabel(record.Type)} ${recordName(record.Name)} → ${formatRecordValue(record)}`,
        value: record,
      })),
    });
  });

/** A zone's ID, which every zone the API returns has. */
export const zoneId = (zone: DnsZoneModel): number => zone.Id as number;

/**
 * From the API's resources to a pull zone: the anti-corruption layer. API
 * quirks are named here, once:
 *
 * - The system hostname is the `Hostnames` entry flagged
 *   `IsSystemHostname`; a pull zone that lists none (a storage zone's list
 *   of its pull zones often has no hostnames) still answers on
 *   `<name>.b-cdn.net`.
 * - `OriginType` 2 is a storage zone, 4 an Edge Script, 0 a URL. The ids of
 *   the other kinds linger (`StorageZoneId: -1`), so only the one the type
 *   names is read.
 * - `POST /pullzone` answers with a body the spec doesn't declare; the
 *   catalogue reads it (`undeclaredBodies`), checked here with
 *   `CreatedPullZoneWire`.
 */
import type { PullZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { Schema } from "effect";
import { decodeObject } from "../kernel/errors.ts";
import { type NewOrigin, type OriginKind, PullZone } from "./model.ts";

/** The parts of a pull zone this object reads. */
export type PullZoneWire = Pick<
  PullZoneModel,
  "Id" | "Name" | "Hostnames" | "StorageZoneId" | "EdgeScriptId" | "OriginUrl"
> & {
  readonly OriginType?: unknown;
};

/**
 * What `POST /pullzone` answers. Its spec declares no body, so there's no
 * generated Schema: the parts read are checked with this, from the pull
 * zone's own fields. `OriginType` is the number the API sends, or the name a
 * dry run's stand-in echoes.
 */
export const CreatedPullZoneWire = Schema.Struct({
  Id: Schema.optional(Schema.Int),
  Name: Schema.optional(Schema.NullOr(Schema.String)),
  OriginType: Schema.optional(Schema.Union([Schema.Int, Schema.String])),
  StorageZoneId: Schema.optional(Schema.Int),
  EdgeScriptId: Schema.optional(Schema.Int),
  OriginUrl: Schema.optional(Schema.NullOr(Schema.String)),
  Hostnames: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          Value: Schema.optional(Schema.NullOr(Schema.String)),
          IsSystemHostname: Schema.optional(Schema.Boolean),
        }),
      ),
    ),
  ),
});

const OBJECT = "Pull zone";

/**
 * Each origin kind as the API says it: `OriginType`'s value and name. Keyed
 * by the kinds the model manages, so a new one doesn't compile until it's mapped.
 */
export const ORIGIN_TYPES: Readonly<Record<NewOrigin["kind"], { readonly value: number; readonly name: string }>> = {
  url: { value: 0, name: "OriginUrl" },
  storage: { value: 2, name: "StorageZone" },
  script: { value: 4, name: "EdgeScript" },
};

const kindOf = (originType: unknown): OriginKind =>
  (Object.entries(ORIGIN_TYPES).find(([, type]) => type.value === originType || type.name === originType)?.[0] as
    | OriginKind
    | undefined) ?? "other";

/** The body fields that set an origin. */
export const originBody = (origin: NewOrigin) => ({
  OriginType: ORIGIN_TYPES[origin.kind].name,
  ...(origin.kind === "storage" ? { StorageZoneId: origin.storageZone } : {}),
  ...(origin.kind === "script" ? { EdgeScriptId: origin.script } : {}),
  ...(origin.kind === "url" ? { OriginUrl: origin.url } : {}),
});

type Named = {
  readonly Name?: string | null;
  readonly Hostnames?: ReadonlyArray<{ readonly Value?: string | null; readonly IsSystemHostname?: boolean }> | null;
};

/** The system hostname: the one flagged, or the `<name>.b-cdn.net` every pull zone gets. */
export const systemHostname = (zone: Named) =>
  zone.Hostnames?.find((host) => host.IsSystemHostname === true)?.Value ?? `${zone.Name ?? ""}.b-cdn.net`;

/** A pull zone's address: `https://` and its system hostname. */
export const pullZoneUrl = (zone: Named) => `https://${systemHostname(zone)}`;

export const pullZoneFromResources = (zone: PullZoneWire | typeof CreatedPullZoneWire.Type) => {
  const kind = kindOf(zone.OriginType);
  const encoded: typeof PullZone.Encoded = {
    id: zone.Id ?? 0,
    name: zone.Name ?? "",
    hostname: systemHostname(zone),
    url: pullZoneUrl(zone),
    origin: {
      kind,
      ...(kind === "storage" && zone.StorageZoneId !== undefined ? { storageZone: zone.StorageZoneId } : {}),
      ...(kind === "script" && zone.EdgeScriptId !== undefined ? { script: zone.EdgeScriptId } : {}),
      ...(kind === "url" && typeof zone.OriginUrl === "string" ? { url: zone.OriginUrl } : {}),
    },
    hostnames: [...new Set((zone.Hostnames ?? []).flatMap((host) => (host.Value ? [host.Value] : [])))],
  };

  return decodeObject(PullZone, OBJECT, zone.Id)(encoded);
};

// What the edge answers with ---------------------------------------------------

/** The header bunny.net's edge adds to every answer: the pull zone that served it. */
export const PULL_ZONE_HEADER = "cdn-pullzone";

/** The pull zone an edge answer came from, or null when it didn't come through bunny.net. */
export const answeredBy = (headers: Readonly<Record<string, string>>) => headers[PULL_ZONE_HEADER] ?? null;

/**
 * Where to ask whether a hostname's DNS reaches the pull zone: plain HTTP (no
 * certificate yet), a path no site or script serves, new on every try so no
 * cached answer stands in.
 */
export const dnsProbeUrl = (hostname: string, attempt: number) => `http://${hostname}/__bunny_dns/${attempt}`;

/** A pull zone's hostnames as the domain steps read them. */
export type HostnamesWire = Pick<PullZoneModel, "Name" | "Hostnames">;

/** The pull zone's entry for a hostname, if it has one. */
export const hostnameEntry = (zone: HostnamesWire, hostname: string) =>
  zone.Hostnames?.find((host) => (host.Value ?? "").trim().toLowerCase().replace(/\.$/, "") === hostname);

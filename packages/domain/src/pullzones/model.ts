/**
 * A pull zone as a person means it: the address it answers on, where it
 * fetches from, and the hostnames it has.
 *
 * | Business object | Resources                                             |
 * | --------------- | ----------------------------------------------------- |
 * | PullZone        | Pull zone (`pullzones.get`)                           |
 * | hostname, url   | its system hostname (`<name>.b-cdn.net`)              |
 * | origin          | its origin: a storage zone, an Edge Script or a URL   |
 * | hostnames       | every hostname it answers on, system and custom       |
 */
import { Schema } from "effect";
import { PullZoneId, ScriptId, StorageZoneId } from "../kernel/ids.ts";

/** Where a pull zone fetches from. `other` covers origins this model doesn't manage (load balancers, containers). */
export const OriginKind = Schema.Literals(["storage", "script", "url", "other"]);
export type OriginKind = typeof OriginKind.Type;

/** The origin, with the one field that says which storage zone, script or URL it is. */
export const Origin = Schema.Struct({
  kind: OriginKind,
  storageZone: Schema.optionalKey(StorageZoneId),
  script: Schema.optionalKey(ScriptId),
  url: Schema.optionalKey(Schema.String),
});
export type Origin = typeof Origin.Type;

const unique = (names: ReadonlyArray<string>) => new Set(names.map((name) => name.toLowerCase())).size === names.length;

export const PullZone = Schema.Struct({
  id: PullZoneId,
  name: Schema.NonEmptyString,
  /** The system hostname: the one bunny.net gives every pull zone. */
  hostname: Schema.NonEmptyString,
  /** `https://` and the system hostname. */
  url: Schema.String,
  origin: Origin,
  /** Every hostname it answers on, the system one included. */
  hostnames: Schema.Array(Schema.NonEmptyString),
}).check(Schema.makeFilter((zone) => (unique(zone.hostnames) ? undefined : "a hostname is listed twice")));
export type PullZone = typeof PullZone.Type;

/** What `create` makes: a pull zone in front of one origin, with custom hostnames. */
export type NewOrigin =
  | { readonly kind: "storage"; readonly storageZone: number }
  | { readonly kind: "script"; readonly script: number }
  | { readonly kind: "url"; readonly url: string };

/** The origin an action's input names, if it names one. (Its rules let it name at most one.) */
export const originOf = (input: {
  readonly originStorage?: number;
  readonly originScript?: number;
  readonly originUrl?: string;
}): NewOrigin | undefined =>
  input.originStorage !== undefined
    ? { kind: "storage", storageZone: input.originStorage }
    : input.originScript !== undefined
      ? { kind: "script", script: input.originScript }
      : input.originUrl !== undefined
        ? { kind: "url", url: input.originUrl }
        : undefined;

// Custom domains --------------------------------------------------------------

/**
 * A custom domain on a pull zone, as `connectDomain` leaves it: on the zone,
 * where its DNS should point, and how far its certificate got. `next` says
 * what's left to do by hand.
 */
export const DomainSetup = Schema.Struct({
  hostname: Schema.NonEmptyString,
  pullZone: PullZoneId,
  /** Where its DNS points: a CNAME to the pull zone's system hostname. */
  cname: Schema.NonEmptyString,
  /** False when the pull zone had it already (a re-run finishing what an earlier one started). */
  added: Schema.Boolean,
  /** `pointing`: the edge answered for it with this pull zone; `not-checked`: nobody waited. */
  dns: Schema.Literals(["pointing", "not-checked"]),
  certificate: Schema.Literals(["issued", "pending", "not-requested"]),
  /** HTTP redirects to HTTPS. */
  forceSsl: Schema.Boolean,
  next: Schema.Array(Schema.String),
});
export type DomainSetup = typeof DomainSetup.Type;

/** What `connectDomain` does past adding the hostname. */
export interface DomainOptions {
  /** Request the free certificate once DNS points here. */
  readonly certificate: boolean;
  /** Wait for DNS and the certificate; without it, say what to do and stop. */
  readonly wait: boolean;
  /** Redirect HTTP to HTTPS once the certificate is there. */
  readonly forceSsl: boolean;
  /** The command that finishes the setup later, for `next` and failures: `bunny sites domains add www.example.com`. */
  readonly retry: string;
}

/** Hostnames compare without case or a trailing dot. */
export const normalHostname = (value: string) => value.trim().toLowerCase().replace(/\.$/, "");

/** A wildcard (`*.example.com`) can't be probed, and its certificate isn't the free one. */
export const isWildcard = (hostname: string) => hostname.startsWith("*.");

/** How long DNS gets to point at the pull zone: the released CLI's 10 minutes, checked more often early on. */
export const DNS_WAIT = {
  timeout: "10 minutes",
  interval: "3 seconds",
  backoff: 1.5,
  maxInterval: "15 seconds",
} as const;

/** How long the free certificate gets once DNS points here. */
export const CERTIFICATE_WAIT = {
  timeout: "3 minutes",
  interval: "5 seconds",
  backoff: 1.5,
  maxInterval: "20 seconds",
} as const;

/** Ask for the certificate again every this many checks: issuance fails while bunny.net's resolvers still see old DNS. */
export const CERTIFICATE_RETRY_EVERY = 3;

import { Data, Option, Schema } from "effect";

/** What identifies a pull zone on the account. */
export const PullZoneId = Schema.Number.pipe(
  Schema.int(),
  Schema.brand("PullZoneId"),
);
export type PullZoneId = typeof PullZoneId.Type;

/** What identifies a hostname within its pull zone. */
export const HostnameId = Schema.Number.pipe(
  Schema.int(),
  Schema.brand("HostnameId"),
);
export type HostnameId = typeof HostnameId.Type;

/** How a hostname's certificate was obtained. `unknown` is also what a hostname without one carries. */
export type CertificateProvision =
  | "unknown"
  | "http01"
  | "dns01"
  | "custom"
  | "managed";

export type CertificateKey = "ecdsa" | "rsa";

const PROVISIONS = ["unknown", "http01", "dns01", "custom", "managed"] as const;
const KEYS = ["ecdsa", "rsa"] as const;

export type CertificateProvisionCode = 0 | 1 | 2 | 3 | 4;
export type CertificateKeyCode = 0 | 1;

export const provisionWithCode = (
  code: CertificateProvisionCode,
): CertificateProvision => PROVISIONS[code];

export const keyWithCode = (code: CertificateKeyCode): CertificateKey =>
  KEYS[code];

/**
 * A name a pull zone answers to. The system hostname is the zone's own,
 * which it always has; every other one is a custom hostname someone
 * added. No certificate material is part of this: only whether there is a
 * certificate, and of what sort.
 */
export interface ZoneHostname {
  readonly id: HostnameId;
  readonly name: string;
  readonly system: boolean;
  /** Its DNS is kept by bunny.net. */
  readonly managed: boolean;
  readonly certified: boolean;
  readonly forceSsl: boolean;
  readonly provision: CertificateProvision;
  readonly key: CertificateKey;
}

/** The order of a zone's hostnames: the system hostname first, then by name. */
export const systemFirst = (a: ZoneHostname, b: ZoneHostname): number =>
  a.system === b.system ? a.name.localeCompare(b.name) : a.system ? -1 : 1;

/** Where a hostname answers: over HTTPS once it has a certificate. A name that already carries a scheme is kept. */
export const hostnameUrl = (
  hostname: Pick<ZoneHostname, "name" | "certified">,
): string =>
  /^https?:\/\//i.test(hostname.name)
    ? hostname.name
    : `${hostname.certified ? "https" : "http"}://${hostname.name}`;

/**
 * Where a script is live, from the hostnames of its zones: the first
 * system hostname is the primary address (the first hostname of all when
 * none is a system one), and every other one is listed after it.
 */
export const liveAddresses = (
  hostnames: ReadonlyArray<ZoneHostname>,
): {
  readonly primary: Option.Option<string>;
  readonly others: ReadonlyArray<string>;
} => {
  const primary = hostnames.find((hostname) => hostname.system) ?? hostnames[0];
  return {
    primary: Option.map(Option.fromNullable(primary), hostnameUrl),
    others: hostnames
      .filter((hostname) => hostname !== primary)
      .map(hostnameUrl),
  };
};

/** No pull zone has this id on the account. */
export class PullZoneNotFound extends Data.TaggedError("PullZoneNotFound")<{
  readonly zone: PullZoneId;
}> {}

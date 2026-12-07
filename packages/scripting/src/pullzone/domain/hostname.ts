import { Brand, Data, Either, Option, Schema } from "effect";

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
  /**
   * Whether the API said if the hostname has a certificate. When it did
   * not, `certified` is false: "not stated, yet certified" is a state
   * nothing means, and nothing builds it.
   */
  readonly certificateStated: boolean;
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
 * Where a hostname is listed as answering, in a listing of a zone's
 * domains: by its certificate when the API states one way or the other,
 * and by whether it forces SSL when the API does not say. Elsewhere
 * (`hostnameUrl`) a hostname with no stated certificate is plain HTTP; the
 * two disagree on that one case, and the listing's rule is the older.
 */
export const listedUrl = (
  hostname: Pick<
    ZoneHostname,
    "name" | "certified" | "certificateStated" | "forceSsl"
  >,
): string =>
  hostnameUrl({
    name: hostname.name,
    certified: hostname.certificateStated
      ? hostname.certified
      : hostname.forceSsl,
  });

/**
 * A zone's system hostname among its hostnames: the first that is marked
 * as the system one, or none. The one pick of it, for the adapter that
 * reads a zone over the API and for the in-memory port alike; generic in
 * what an entry is, so that the adapter picks before it has made the
 * entry a `ZoneHostname`.
 */
export const systemHostnameAmong = <H extends Pick<ZoneHostname, "system">>(
  hostnames: ReadonlyArray<H>,
): Option.Option<H> =>
  Option.fromNullable(hostnames.find((hostname) => hostname.system));

/** The name a custom hostname is pointed at with a CNAME: the zone's system hostname, without a scheme. None for a zone that has no system hostname. */
export const cnameTargetOf = (
  hostnames: ReadonlyArray<ZoneHostname>,
): Option.Option<string> =>
  Option.map(
    Option.fromNullable(hostnames.find((hostname) => hostname.system)),
    (hostname) => hostname.name.replace(/^https?:\/\//i, ""),
  );

/**
 * A domain name as someone typed it, cleaned of what is not part of it:
 * the spaces around it, a scheme, trailing slashes. The spelling is kept,
 * capitals included: it is what the API is sent.
 */
export type DomainName = string & Brand.Brand<"DomainName">;

const asDomainName = Brand.nominal<DomainName>();

/** The domain name in what was typed, or none when nothing is left of it. */
export const domainNameFrom = (typed: string): Option.Option<DomainName> => {
  const unschemed = typed.trim().replace(/^https?:\/\//i, "");
  // A loop, not /\/+$/: that pattern backtracks quadratically on a run of slashes followed by anything else.
  let end = unschemed.length;
  while (end > 0 && unschemed[end - 1] === "/") end--;
  const name = unschemed.slice(0, end);
  return name === "" ? Option.none() : Option.some(asDomainName(name));
};

/** Held by this module alone: a constructor that asks for it can be called from nowhere else. */
const made: unique symbol = Symbol("made by the pull-zone domain");

/**
 * A domain name found on a pull zone: the zone, the zone's entry for it
 * as it was read, and the spelling typed. Only `attachedTo` builds one, so
 * a write that takes one is a write for a name that was on the zone when
 * it was last read. The entry is that reading: it goes stale like any other.
 *
 * A class with a private field, and not an interface: a copy made by a
 * spread (`{ ...attached, zone: other }`) lacks the field and is not one,
 * and an instance is frozen, so its zone, entry and name are not changed
 * in place. A copy the compiler does not refuse (`Object.assign`, a
 * structured clone, a `Proxy`, `any`) is refused where it is spent, by
 * `spentHostname` below.
 */
export class AttachedHostname {
  readonly #made = made;
  constructor(
    token: typeof made,
    readonly zone: PullZoneId,
    readonly entry: ZoneHostname,
    /** The spelling typed, which is the one sent. */
    readonly name: DomainName,
  ) {
    if (token !== this.#made) {
      throw new Error("an AttachedHostname is made by attachedTo");
    }
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static made(value: unknown): value is AttachedHostname {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** A hostname of a zone that someone added, and so can take away. Only `removable` builds one. */
export class RemovableHostname {
  readonly #made = made;
  constructor(
    token: typeof made,
    readonly attached: AttachedHostname,
  ) {
    if (token !== this.#made) {
      throw new Error("a RemovableHostname is made by removable");
    }
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static made(value: unknown): value is RemovableHostname {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * `hostname` if this module made it, and what it carries too; a defect
 * otherwise. The compiler refuses a spread copy and not every copy
 * (`Object.assign({}, attached, { zone })` type-checks), so a write asks
 * this first: a forged hostname is a bug in the caller, found before a
 * request is sent for it.
 */
export const spentHostname = <A extends AttachedHostname | RemovableHostname>(
  hostname: A,
): A => {
  const genuine = AttachedHostname.made(hostname)
    ? true
    : RemovableHostname.made(hostname) &&
      AttachedHostname.made(hostname.attached);
  if (!genuine) {
    throw new Error("a hostname that the pull-zone domain did not make");
  }
  return hostname;
};

/** Whether a zone's entry is this name: without regard to case, as the API matches them. */
const answersTo = (hostname: ZoneHostname, name: DomainName): boolean =>
  hostname.name.toLowerCase() === name.toLowerCase();

/**
 * The name as attached to the zone, given the zone's hostnames as just
 * read; none when the zone has no such entry. The only maker of an
 * `AttachedHostname`, and not part of the package's entry: a command gets
 * one from a use case that has read the zone.
 */
export const attachedTo = (
  zone: PullZoneId,
  hostnames: ReadonlyArray<ZoneHostname>,
  name: DomainName,
): Option.Option<AttachedHostname> =>
  Option.map(
    Option.fromNullable(hostnames.find((entry) => answersTo(entry, name))),
    (entry) => new AttachedHostname(made, zone, entry, name),
  );

/** The attached hostname as one that can be removed, which a zone's system hostname cannot. */
export const removable = (
  attached: AttachedHostname,
): Either.Either<RemovableHostname, SystemHostnameNotRemovable> =>
  attached.entry.system
    ? Either.left(new SystemHostnameNotRemovable({ name: attached.name }))
    : Either.right(new RemovableHostname(made, attached));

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
  /** The field the API's error names, when it names one. */
  readonly field?: string;
}> {}

/** The zone has no hostname of this name. */
export class HostnameNotOnZone extends Data.TaggedError("HostnameNotOnZone")<{
  readonly zone: PullZoneId;
  readonly name: DomainName;
}> {}

/** The name is the zone's own hostname, which stays as long as the zone does. */
export class SystemHostnameNotRemovable extends Data.TaggedError(
  "SystemHostnameNotRemovable",
)<{
  readonly name: DomainName;
}> {}

/** The API accepted the request for a certificate, and the zone then shows none on the hostname. */
export class CertificateNotIssued extends Data.TaggedError(
  "CertificateNotIssued",
)<{
  readonly name: DomainName;
}> {}

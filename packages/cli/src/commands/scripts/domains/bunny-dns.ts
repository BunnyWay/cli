import { Context, Data, type Effect, type Option } from "effect";
import type { SharedFailure } from "@/core/effect/api-failures.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";

/**
 * Bunny DNS, as the custom-domain setup uses it: when the domain's zone is
 * on the account, the record can be added for the person instead of asking
 * them to set a CNAME.
 *
 * The DNS family has not moved to Effect, so the live service is the old
 * functions behind the seam (`commands/scripts/hostnames/index.ts`). They
 * ask their own questions and print their own lines, through the old
 * stack: this is not a terminal service, and a test scripts it whole.
 *
 * This file imports nothing of the family, so that no import cycle through
 * `family.ts` can meet the tag before it is made.
 */

/** A Bunny DNS zone of the account that holds a hostname. */
export interface FoundDnsZone {
  readonly id: number;
  readonly domain: string;
  /** Whether the registrar delegates the domain to bunny.net's nameservers: when it does not, a record here does not resolve yet. */
  readonly delegated: boolean;
  /** The nameservers the registrar should delegate to. */
  readonly nameservers: ReadonlyArray<string>;
}

/** What became of the offer to point a record at the pull zone. */
export type DnsRecordOutcome = "created" | "updated" | "exists" | "declined";

/**
 * Looking for the zone failed, whatever with: the setup goes on without
 * Bunny DNS. `reason` is the old stack's sentence when the API answered
 * with an error (without the body it quotes for a page that is not JSON),
 * else the system's code for the failure, else a fixed word; never the
 * message of anything else that was thrown.
 */
export class BunnyDnsUnavailable extends Data.TaggedError(
  "BunnyDnsUnavailable",
)<{
  readonly reason: string;
}> {}

/**
 * A Bunny DNS write the person had confirmed could not be completed, and
 * not by an answer of the API's: the connection failed, or the answer was
 * JSON that does not parse. `code` is the system's code for it, or a
 * fixed word. (A page that is not JSON is the old stack's own error, a
 * `LegacyFailure`.)
 */
export class BunnyDnsFailed extends Data.TaggedError("BunnyDnsFailed")<{
  readonly code: string;
}> {}

/**
 * The working directory could not be linked to a DNS zone: the link file
 * could not be written. Not a request, and not worded as one. `code` is
 * the system's code for it, or a fixed word.
 */
export class DnsZoneLinkFailed extends Data.TaggedError("DnsZoneLinkFailed")<{
  readonly domain: string;
  readonly code: string;
}> {}

/** How a confirmed write fails: the API's refusal as the old stack words it, a failure with a code, or no credential. */
export type BunnyDnsWriteFailure =
  | LegacyFailure
  | BunnyDnsFailed
  | Extract<
      SharedFailure,
      { readonly _tag: "NotLoggedIn" | "ProfileNotFound" }
    >;

export interface BunnyDnsService {
  /** The account's zone that holds the hostname, with whether it is delegated. None when the domain is not on Bunny DNS. */
  readonly findZone: (
    hostname: string,
  ) => Effect.Effect<Option.Option<FoundDnsZone>, BunnyDnsUnavailable>;
  /** The longest suffix of the hostname, the hostname itself included, that is delegated to bunny.net's nameservers and so could have a zone. Asks DNS, not the API. */
  readonly findDelegatedCandidate: (
    hostname: string,
  ) => Effect.Effect<Option.Option<string>, BunnyDnsUnavailable>;
  /** Offers to create a zone for `domain`. None when the person declines. */
  readonly offerZone: (offer: {
    readonly hostname: string;
    readonly domain: string;
  }) => Effect.Effect<Option.Option<FoundDnsZone>, BunnyDnsWriteFailure>;
  /** Offers to point the hostname's record at the pull zone; a record that already does is left alone, unasked. */
  readonly offerRecord: (offer: {
    readonly hostname: string;
    readonly pullZone: number;
    readonly zone: FoundDnsZone;
  }) => Effect.Effect<DnsRecordOutcome, BunnyDnsWriteFailure>;
  /** Links the working directory to the zone, for the DNS commands run there later; asks first when it is linked to another zone. Writes a file and sends nothing. */
  readonly linkDirectory: (
    zone: FoundDnsZone,
  ) => Effect.Effect<void, LegacyFailure | DnsZoneLinkFailed>;
}

export class BunnyDns extends Context.Tag("@bunny.net/cli/BunnyDns")<
  BunnyDns,
  BunnyDnsService
>() {}

/** The sentence for a `BunnyDnsFailed`, where a command prints one. */
export const bunnyDnsFailedMessage = (failure: BunnyDnsFailed): string =>
  `The Bunny DNS request could not be completed (${failure.code}).`;

/** The sentence for a `DnsZoneLinkFailed`, where a command prints one. */
export const dnsZoneLinkFailedMessage = (failure: DnsZoneLinkFailed): string =>
  `Could not link this directory to DNS zone ${failure.domain} (${failure.code}).`;

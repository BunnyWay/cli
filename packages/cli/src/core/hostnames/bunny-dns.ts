import { Context, Data, type Effect, type Option } from "effect";
import type { SharedFailure } from "@/core/effect/api-failures.ts";

/**
 * Bunny DNS, as the custom-domain setup uses it: when the domain's zone is
 * on the account, the record can be added for the person instead of asking
 * them to set a CNAME.
 *
 * The live service is the DNS family's (`commands/dns/bunny-dns.ts`): it
 * asks its own questions and prints its own lines on the terminal
 * services, and a test scripts it whole.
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

/** Looking for the zone failed, whatever with: the setup goes on without Bunny DNS. `reason` is printed under `--verbose`. */
export class BunnyDnsUnavailable extends Data.TaggedError(
  "BunnyDnsUnavailable",
)<{
  readonly reason: string;
}> {}

/** A Bunny DNS write the person had confirmed could not reach the API. `code` is the system's code for it, or a fixed word. */
export class BunnyDnsFailed extends Data.TaggedError("BunnyDnsFailed")<{
  readonly code: string;
}> {}

/** A confirmed Bunny DNS write the API took and did not carry out as asked, with what to do instead. */
export class BunnyDnsRefused extends Data.TaggedError("BunnyDnsRefused")<{
  readonly message: string;
  readonly hint: string;
}> {}

/** The working directory could not be linked to a DNS zone: the link file could not be written. `code` is the system's code for it, or a fixed word. */
export class DnsZoneLinkFailed extends Data.TaggedError("DnsZoneLinkFailed")<{
  readonly domain: string;
  readonly code: string;
}> {}

/** How a confirmed write fails. */
export type BunnyDnsWriteFailure =
  | SharedFailure
  | BunnyDnsFailed
  | BunnyDnsRefused;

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
  ) => Effect.Effect<void, SharedFailure | DnsZoneLinkFailed>;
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

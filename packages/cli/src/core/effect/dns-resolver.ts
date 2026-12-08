import { Context, type Effect } from "effect";

export interface DnsResolverService {
  /**
   * Whether `hostname` is seen pointing at `target` from this machine: a
   * CNAME to it, or an address they share. It does not fail: a name that
   * does not resolve does not point yet.
   */
  readonly pointsAt: (
    hostname: string,
    target: string,
  ) => Effect.Effect<boolean>;
}

/** What DNS answers for a hostname, as this machine and a public resolver see it. */
export class DnsResolver extends Context.Tag("@bunny.net/cli/DnsResolver")<
  DnsResolver,
  DnsResolverService
>() {}

/**
 * What commands on the Effect bridge still import from the old stack.
 *
 * `boundary.test.ts` compares this list with the imports it finds, both
 * ways: an import from a guarded module that is not listed fails, and a
 * listed import that is gone fails until its entry is removed. So the list
 * only shrinks, and it is the whole of what is left to migrate.
 *
 * Each listed import carries a `// TODO(effect-migration):` comment on the
 * line above it, in its file.
 */
export interface LegacyImport {
  /** The importing file, relative to `packages/cli/src`. */
  readonly file: string;
  /** The module specifier, as written. */
  readonly module: string;
  /** The exported name imported, never an alias. */
  readonly symbol: string;
  /** Why it stays, and what removes it. */
  readonly reason: string;
}

const SEAM = "commands/scripts/hostnames/index.ts";
const BUNNY_DNS = "@/core/hostnames/bunny-dns.ts";
const LIVE = "commands/scripts/domains/live.ts";

/** Nothing listed here adds a hostname, issues a certificate or sets force SSL: those go through the pull-zone context. */
export const LEGACY_IMPORTS: ReadonlyArray<LegacyImport> = [
  {
    file: SEAM,
    module: "@bunny.net/openapi-client",
    symbol: "createCoreClient",
    reason:
      "The old core client the four Bunny DNS functions below are called with, built from the run's one credential. Goes when the DNS family moves to Effect.",
  },
  {
    file: SEAM,
    module: BUNNY_DNS,
    symbol: "findBunnyDnsZone",
    reason:
      "Finds the account's DNS zone for a custom domain, behind the BunnyDns service. Reads only. Goes when the DNS family moves.",
  },
  {
    file: SEAM,
    module: BUNNY_DNS,
    symbol: "findDelegatedZoneCandidate",
    reason:
      "Asks DNS which parent of a domain is delegated to bunny.net, behind the BunnyDns service. No API request. Goes when the DNS family moves.",
  },
  {
    file: SEAM,
    module: BUNNY_DNS,
    symbol: "offerBunnyDnsZone",
    reason:
      "Offers to create a DNS zone and creates it, asking and printing through the old stack, behind the BunnyDns service. Goes when the DNS family moves.",
  },
  {
    file: SEAM,
    module: BUNNY_DNS,
    symbol: "offerBunnyDnsRecord",
    reason:
      "Offers to point a DNS record at the pull zone and writes it, asking and printing through the old stack, behind the BunnyDns service. Goes when the DNS family moves.",
  },
  {
    file: SEAM,
    module: "@/commands/dns/interactive.ts",
    symbol: "autoLinkDnsZone",
    reason:
      "Links the working directory to a Bunny DNS zone found while a custom domain is set up, asking first when it is linked to another, behind the BunnyDns service. Writes a file and sends nothing. Goes when the DNS family moves.",
  },
  {
    file: LIVE,
    module: "@/core/hostnames/client.ts",
    symbol: "probeTlsCertificate",
    reason:
      "The HTTPS handshake check after a certificate is issued, behind the TlsProbe service. It reads no account and writes nothing. Goes when the shared hostnames module moves.",
  },
  {
    file: LIVE,
    module: "@/core/hostnames/dns.ts",
    symbol: "defaultResolvers",
    reason:
      "The system's resolver and a public one, for the DNS wait, behind the DnsResolver service. Goes when the shared hostnames module moves.",
  },
  {
    file: LIVE,
    module: "@/core/hostnames/dns.ts",
    symbol: "anyResolverPointsAt",
    reason:
      "Whether a domain points at the pull zone's hostname, for the DNS wait, behind the DnsResolver service. Goes when the shared hostnames module moves.",
  },
];

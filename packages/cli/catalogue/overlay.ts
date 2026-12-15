/**
 * What a person types to run an operation, and how it reads at a terminal.
 *
 * Read by `scripts/generate-catalogue.ts` only, never at runtime: the
 * generator checks every name here against the spec and copies what a
 * command needs into the catalogue.
 */

/** How a generated command behaves for a person at a terminal. */
export interface Dx {
  /** The one-line description in help; the spec's summary is used when left out. */
  readonly describe?: string;
  /** Query or body inputs taken by position after the path parameters, in order. */
  readonly positional?: ReadonlyArray<string>;
  /** Columns of a table, or rows of a key-value block, in order. Dotted paths reach into arrays. */
  readonly columns?: ReadonlyArray<string>;
  /** Other spellings of the leaf. */
  readonly aliases?: ReadonlyArray<string>;
  /** Asked for when missing and a person can answer; otherwise the flag is required. */
  readonly ask?: ReadonlyArray<string>;
  /** A missing path parameter picked from the rows of a list command: `{ pullZoneId: "pullzones.list" }`. */
  readonly pick?: Readonly<
    Record<string, { readonly from: string; readonly label: string }>
  >;
  /** The confirmation before a write; `{name}` is filled from the input. Destructive commands always confirm. */
  readonly confirm?: string;
  /** Printed after a write succeeds; `{name}` is filled from the input. */
  readonly success?: string;
  /** Shown while the request runs. */
  readonly spinner?: string;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
}

/** OpenAPI tag → the family its commands belong to when the tag's operations are generated. */
export const groups: Readonly<
  Record<string, { readonly name: string; readonly description: string }>
> = {
  Billing: { name: "billing", description: "Read billing details and charges" },
  Affiliate: {
    name: "billing",
    description: "Read billing details and charges",
  },
  Statistics: { name: "statistics", description: "Read traffic statistics" },
  Countries: {
    name: "countries",
    description: "List countries and their tax rates",
  },
  Region: {
    name: "regions",
    description: "List CDN regions and their pricing",
  },
  "API Keys": { name: "api-keys", description: "List the account's API keys" },
  AuditLog: { name: "audit-log", description: "Read the account audit log" },
  Pricing: { name: "pricing", description: "Estimate the price of a resource" },
  Purge: { name: "purge", description: "Purge URLs from the CDN cache" },
};

/**
 * operationId → command path below `bunny`. An operation whose tag is in
 * `groups` is generated even when it is not named here; an operation of
 * any other tag is generated only when named here, into the family that
 * already owns its first word.
 */
export const commands: Readonly<Record<string, string>> = {
  GetBillingDetailsEndpoint_GetBillingDetails: "billing show",
  GetBillingSummaryEndpoint_GetSummaryEndpoint: "billing summary",
  GetPaymentRequestsEndpoint_GetPaymentRequests: "billing payment-requests",
  GetAffiliateDetailsEndpoint_AffiliateDetails: "billing affiliate",
  StatisticsPublic_GetStatistics: "statistics show",
  GetOptimizerStatisticsEndpoint_GetOptimizerStatistics: "statistics optimizer",
  GetOriginShieldConcurrencyStatisticsEndpoint_GetOriginShieldConcurrencyStatistics:
    "statistics origin-shield",
  GetSafeHopStatisticsEndpoint_GetSafeHopStatistics: "statistics safehop",
  CountriesPublic_GetCountryList: "countries list",
  RegionPublic_Index: "regions list",
  ApiKeyPublic_GetApiKeysByAccountEndpoint: "api-keys list",
  GetUserAuditLogEndpoint_GetUserAuditLog: "audit-log list",
  GetPriceEstimationEndpoint_GetPriceEstimation: "pricing show",
  PurgePublic_IndexPost: "purge url",
  // Mounted inside a family that is still hand-written.
  DnsZonePublic_CheckAvailability: "dns zone check-availability",
};

/** Operations never exposed: binary answers the runner cannot print yet, and anything that should never be one call away. */
export const hidden: ReadonlySet<string> = new Set([
  "CloseAccountEndpoint_CloseAccount",
  "DownloadPaymentRequestInvoicePdfEndpoint_DownloadPaymentRequestInvoicePdf",
  "BillingSummaryPublic_GetBillingSummaryPdf",
]);

/** Default fields per response model: the table columns, and what JSON shows without `--fields` or `--full`. */
export const views: Readonly<Record<string, ReadonlyArray<string>>> = {
  CountryModel: ["IsoCode", "Name", "IsEU", "TaxRate"],
  RegionModel: [
    "Id",
    "RegionCode",
    "Name",
    "ContinentCode",
    "PricePerGigabyte",
  ],
  ApiKeyModel: ["Id", "Roles"],
  PaymentRequestModel: ["Id", "Description", "Amount", "DateDue", "Paid"],
  BillingSummaryItem: ["PullZoneId", "MonthlyUsage", "MonthlyBandwidthUsed"],
  BillingModel: [
    "Balance",
    "ThisMonthCharges",
    "AvailableBalance",
    "MonthlyBandwidthUsed",
    "BillingEnabled",
  ],
  BillingAffiliateDetailsModel: [
    "AffiliateBalance",
    "AffiliateUrl",
    "MinimumPayoutAmount",
  ],
  PriceEstimationModel: [
    "PricingType",
    "PricePerUnit",
    "UnitDescription",
    "EstimatedCost",
  ],
};

/** Fields kept out of every view, shown only when asked for by name with `--fields`. */
export const secretFields: ReadonlyArray<string> = [
  "Key",
  "Password",
  "ReadOnlyPassword",
  "ApiKey",
  "AccessKey",
];

/** The human side of each command, by command path. */
export const dx: Readonly<Record<string, Dx>> = {
  "billing show": {
    describe: "Show the account balance and this month's charges.",
  },
  "billing summary": {
    describe: "Show this month's charges per pull zone.",
    examples: [["$0 billing summary", "Charges per pull zone this month"]],
  },
  "billing payment-requests": { describe: "List pending payment requests." },
  "billing affiliate": { describe: "Show affiliate balance and link." },
  "statistics show": {
    describe: "Show traffic statistics for the account or one pull zone.",
    examples: [
      [
        "$0 statistics show --pull-zone 123 --date-from 2026-12-01",
        "One pull zone since the 1st",
      ],
    ],
  },
  "statistics optimizer": {
    describe: "Show Bunny Optimizer statistics for a pull zone.",
    pick: { pullZoneId: { from: "pullzones.list", label: "Pull zone" } },
  },
  "statistics origin-shield": {
    describe: "Show Origin Shield queue statistics for a pull zone.",
    pick: { pullZoneId: { from: "pullzones.list", label: "Pull zone" } },
  },
  "statistics safehop": {
    describe: "Show SafeHop statistics for a pull zone.",
    pick: { pullZoneId: { from: "pullzones.list", label: "Pull zone" } },
  },
  "countries list": {
    describe: "List countries with their tax rates.",
    aliases: ["ls"],
  },
  "regions list": {
    describe: "List CDN regions with their price per GB.",
    aliases: ["ls"],
  },
  "api-keys list": {
    describe: "List the account's API keys.",
    aliases: ["ls"],
  },
  "audit-log list": {
    describe: "List audit log entries for one day.",
    examples: [
      [
        "$0 audit-log list 2026-12-01 --limit 20",
        "The first 20 entries of a day",
      ],
    ],
  },
  "pricing show": {
    describe: "Show the price of a resource, and an estimate for a usage.",
  },
  "purge url": {
    describe: "Purge a URL from the CDN cache.",
    positional: ["url"],
    ask: ["url"],
    confirm: "Purge {url} from the cache?",
    spinner: "Purging",
    success: "Purged {url}.",
    examples: [
      ["$0 purge url https://example.b-cdn.net/style.css", "Purge one file"],
      [
        "$0 purge url 'https://example.b-cdn.net/assets/*' --force",
        "Purge a path, without asking",
      ],
    ],
  },
  "dns zone check-availability": {
    describe: "Check whether a domain can be added as a DNS zone.",
    positional: ["Name"],
    ask: ["Name"],
    spinner: "Checking",
    examples: [
      [
        "$0 dns zone check-availability example.com",
        "Can example.com be added?",
      ],
    ],
  },
};

/** List commands the pickers read, not exposed as commands themselves unless named in `commands`. */
export const pickSources: Readonly<Record<string, string>> = {
  "pullzones.list": "PullZonePublic_IndexAll",
};

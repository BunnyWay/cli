import type { Overlay } from "./types.ts";

/** Account-wide families generated whole: billing, statistics, purge and the lookups. */
export default {
  api: "core",
  groups: {
    Billing: {
      name: "billing",
      description: "Read billing details and charges",
    },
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
    "API Keys": {
      name: "api-keys",
      description: "List the account's API keys",
    },
    AuditLog: { name: "audit-log", description: "Read the account audit log" },
    Pricing: {
      name: "pricing",
      description: "Estimate the price of a resource",
    },
    Purge: { name: "purge", description: "Purge URLs from the CDN cache" },
  },
  commands: {
    GetBillingDetailsEndpoint_GetBillingDetails: "billing show",
    GetBillingSummaryEndpoint_GetSummaryEndpoint: "billing summary",
    GetPaymentRequestsEndpoint_GetPaymentRequests: "billing payment-requests",
    GetAffiliateDetailsEndpoint_AffiliateDetails: "billing affiliate",
    StatisticsPublic_GetStatistics: "statistics show",
    GetOptimizerStatisticsEndpoint_GetOptimizerStatistics:
      "statistics optimizer",
    GetOriginShieldConcurrencyStatisticsEndpoint_GetOriginShieldConcurrencyStatistics:
      "statistics origin-shield",
    GetSafeHopStatisticsEndpoint_GetSafeHopStatistics: "statistics safehop",
    CountriesPublic_GetCountryList: "countries list",
    RegionPublic_Index: "regions list",
    ApiKeyPublic_GetApiKeysByAccountEndpoint: "api-keys list",
    GetUserAuditLogEndpoint_GetUserAuditLog: "audit-log list",
    GetPriceEstimationEndpoint_GetPriceEstimation: "pricing show",
    PurgePublic_IndexPost: "purge url",
  },
  hidden: [
    "CloseAccountEndpoint_CloseAccount",
    "DownloadPaymentRequestInvoicePdfEndpoint_DownloadPaymentRequestInvoicePdf",
    "BillingSummaryPublic_GetBillingSummaryPdf",
  ],
  views: {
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
  },
  dx: {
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
  },
  pickSources: {
    "pullzones.list": "PullZonePublic_IndexAll",
  },
} satisfies Overlay;

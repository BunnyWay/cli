/**
 * Account: billing, API keys, the audit log, countries, regions, search,
 * pricing and account management. The rest of the core API that no product
 * team owns.
 *
 * Owner: the Platform team (see .github/CODEOWNERS).
 * Spec: specs/core.json (tags Billing, Affiliate, API Keys, Countries, Region, Search, AuditLog, User, Pricing).
 */
import type { ProductOverlay } from "./types.ts";

export const overlay: ProductOverlay = {
  groups: {
    Billing: { name: "billing", description: "Read billing details" },
    Affiliate: { name: "billing", description: "Read billing details" },
    "API Keys": { name: "api-keys", description: "List API keys" },
    Countries: { name: "countries", description: "List countries" },
    Region: { name: "regions", description: "List regions" },
    Search: { name: "search-api", description: "Global search across resources" },
    AuditLog: { name: "audit-log", description: "Read the account audit log" },
    User: { name: "account", description: "Account management" },
    Pricing: { name: "pricing", description: "Price estimates" },
  },

  commands: {
    CountriesPublic_GetCountryList: "countries list",
    RegionPublic_Index: "regions list",
    ApiKeyPublic_GetApiKeysByAccountEndpoint: "api-keys list",
    SearchPublic_GlobalSearchEndpoint: "search-api query",
    GetBillingDetailsEndpoint_GetBillingDetails: "billing details",
    GetBillingSummaryEndpoint_GetSummaryEndpoint: "billing summary",
    BillingSummaryPublic_GetBillingSummaryPdf: "billing summary-pdf",
    GetPaymentRequestsEndpoint_GetPaymentRequests: "billing payment-requests",
    DownloadPaymentRequestInvoicePdfEndpoint_DownloadPaymentRequestInvoicePdf: "billing payment-request-pdf",
    GetAffiliateDetailsEndpoint_AffiliateDetails: "billing affiliate",
    GetUserAuditLogEndpoint_GetUserAuditLog: "audit-log list",
    GetPriceEstimationEndpoint_GetPriceEstimation: "pricing estimate",
  },

  hidden: [
    // A tool an agent can call by accident should not be able to close the account.
    "CloseAccountEndpoint_CloseAccount",
  ],

  // `api-keys list` answers with every key on the account (`ApiKeyModel.Key`). Secret fields match by
  // name, so a pull zone tag's `Key` is withheld from agents and `--verbose` too; the CLI still prints it.
  secretFields: ["Key"],
};

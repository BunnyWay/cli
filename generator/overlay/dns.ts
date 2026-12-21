/**
 * DNS: zones and records.
 *
 * Owner: the DNS team (see .github/CODEOWNERS).
 * Spec: specs/core.json (tag DNS Zone).
 */
import { readTable } from "./content.ts";
import type { ObjectOverlay, ProductOverlay } from "./types.ts";

/** Record presets, the actions' `args`: content/dns/presets.jsonc. */
const PRESETS =
  readTable<ReadonlyArray<{ readonly id: string; readonly title: string; readonly description: string }>>(
    "dns/presets.jsonc",
  );

/** A DNS zone, by its id or domain: the id the zone's and its records' actions take. */
const zoneId = { name: "zone", schema: "DnsZoneId" } as const;

/**
 * What to set at the registrar: the zone's nameservers, bunny.net's own or
 * its custom ones, and whether bunny.net has seen them yet. The released CLI
 * also asked the registry's nameservers live; that's DNS from this machine,
 * which the CLI doesn't do, so this says what the API knows.
 */
const zones: ObjectOverlay = {
  path: ["dns", "zones"],
  singular: "DNS zone",
  description: "DNS zones: where they're delegated, and their records as a zone file",
  id: zoneId,
  // The generated export answers with the file's bytes, which a command prints as nothing.
  replaces: { export: "dns.zones.export" },
  actions: [
    {
      name: "export",
      summary: "Export a DNS zone's records as a BIND zone file: printed, or written with --out",
      target: "one",
      readOnly: true,
      fields: [
        {
          key: "out",
          type: "string",
          description: "Write it to this file, e.g. example.com.zone, instead of printing it",
        },
      ],
      handler: "dns.zones.export",
      output: "ZoneFile",
      writes: "files",
    },
    {
      name: "nameservers",
      summary: "Show the nameservers to set at the domain's registrar, and whether bunny.net has seen them",
      target: "one",
      readOnly: true,
      handler: "dns.zones.nameservers",
      output: "ZoneNameservers",
    },
  ],
};

/** Record presets: each is data the actions take as `args`, so a new one needs no code. */
const records: ObjectOverlay = {
  path: ["dns", "records"],
  singular: "DNS zone",
  description: "Record sets for mail providers, verification and policies",
  id: zoneId,
  actions: [
    {
      name: "preset",
      summary: "Add a preset's records to a DNS zone (mail providers, verification, policies), skipping ones it has",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "preset",
          type: "string",
          required: true,
          positional: true,
          description: `The preset, by name or alias: ${PRESETS.map((preset) => preset.id).join(", ")}. See \`bunny dns records presets\``,
          ask: {
            message: "Preset",
            choices: {
              fixed: PRESETS.map((preset) => ({ title: `${preset.title}: ${preset.description}`, value: preset.id })),
            },
          },
        },
        {
          key: "params",
          flag: "param",
          type: "map",
          description: "The preset's values, e.g. did=did:plc:abc123. `bunny dns records presets` lists each preset's",
        },
      ],
      handler: "dns.records.preset",
      args: { presets: PRESETS },
      output: "PresetApplied",
    },
    {
      name: "presets",
      summary: "List the record presets `dns records preset` adds, with the values each takes",
      target: "none",
      readOnly: true,
      handler: "dns.records.presets",
      args: { presets: PRESETS },
      output: "DnsPresets",
    },
  ],
};

export const overlay: ProductOverlay = {
  dashboard: { DnsZoneId: "/dns/zones/{id}" },

  groups: {
    "DNS Zone": {
      name: "dns",
      description: "Manage DNS zones and records",
      docs: "https://bunny.net/docs/dns",
      dashboard: "/dns",
    },
  },

  commands: {
    DnsZonePublic_Index: "dns zones list",
    DnsZonePublic_Index2: "dns zones get",
    DnsZonePublic_Add: "dns zones create",
    DnsZonePublic_Update: "dns zones update",
    DnsZonePublic_Delete: "dns zones delete",
    DnsZonePublic_Export: "dns zones export",
    DnsZonePublic_Import: "dns zones import",
    DnsZonePublic_CheckAvailability: "dns zones check-availability",
    DnsZonePublic_IssueWildcardCertificate: "dns zones issue-certificate",
    ManageDnsZoneDnsSecEndpoint_EnableDnsSecDnsZone: "dns zones dnssec enable",
    ManageDnsZoneDnsSecEndpoint_DisableDnsSecDnsZone: "dns zones dnssec disable",
    GetDnsZoneStatisticsEndpoint_Statistics: "dns zones stats",
    DnsZonePublic_ListDnsZoneRecords: "dns records list",
    DnsZonePublic_AddRecord: "dns records add",
    DnsZonePublic_UpdateRecord: "dns records update",
    DnsZonePublic_DeleteRecord: "dns records delete",
    TriggerDnsZoneRecordScanEndpoint_TriggerScan: "dns records scan",
    TriggerDnsZoneRecordScanEndpoint_GetLatestScan: "dns records scan-result",
  },

  views: {
    DnsZoneModel: [
      "Id",
      "Domain",
      "DnsSecEnabled",
      "NameserversDetected",
      "Nameserver1",
      "Nameserver2",
      "DateModified",
    ],
    DnsRecordModel: ["Id", "Type", "Name", "Value", "Ttl", "Disabled", "Accelerated", "Priority", "Weight", "Port"],
  },

  bodyFields: {
    // What most records need, plus a linked pull zone or script and CAA's flags and tag.
    // Smart routing, monitoring and geolocation go through --body.
    "dns.records.add": [
      "Type",
      "Name",
      "Value",
      "Ttl",
      "Priority",
      "Weight",
      "Port",
      "Flags",
      "Tag",
      "Accelerated",
      "PullZoneId",
      "ScriptId",
      "Disabled",
      "Comment",
    ],
    "dns.records.update": [
      "Id",
      "Type",
      "Name",
      "Value",
      "Ttl",
      "Priority",
      "Weight",
      "Port",
      "Flags",
      "Tag",
      "Accelerated",
      "PullZoneId",
      "ScriptId",
      "Disabled",
      "Comment",
    ],
  },

  agentTools: {
    "dns.zones.list": "List DNS zones on the account.",
    "dns.records.list": "List the records in a DNS zone.",
    "dns.records.add": "Add a record to a DNS zone. Type accepts a name such as A, CNAME or TXT.",
    "dns.records.delete": "Delete a record from a DNS zone. Confirm with the user first.",
  },

  // The import endpoint takes a BIND zone file as its body, which the spec leaves out: `--file example.com.zone`.
  undeclaredRequestBodies: { "dns.zones.import": "text/plain" },

  undeclaredBodies: [
    // POST /dnszone documents its 201 without content; the API returns the new zone, as POST /pullzone does.
    "dns.zones.create",
  ],

  // POSTs that set a zone's or a record's fields, so a retry after a lost answer changes nothing more.
  idempotent: ["dns.zones.update", "dns.records.update"],

  // `bunny dns records list example.com`: a zone is known by its domain.
  idLookups: { DnsZoneId: { from: "dns.zones.list", name: "Domain", noun: "DNS zone" } },

  settings: {
    // `bunny dns zones logging enable example.com --anonymize`, as the released CLI's `dns zones logging`.
    "dns zones logging": {
      update: "dns.zones.update",
      read: "dns.zones.get",
      noun: "query logging",
      options: {
        logging: { field: "LoggingEnabled", description: "Keep DNS query logs" },
        anonymize: { field: "LoggingIPAnonymizationEnabled", description: "Anonymize client IPs in the logs" },
      },
      defaults: ["logging"],
      values: {
        anonymization: { field: "LogAnonymizationType", description: "Drop an IP's last digit, or the whole IP" },
      },
    },
  },

  objects: [zones, records],

  prompts: {
    "dns.records.add": {
      ask: [
        // The zone's picker comes from its id lookup (DnsZoneId above).
        { field: "zoneId", message: "DNS zone" },
        "Type",
        "Name",
        "Value",
      ],
    },
  },
};

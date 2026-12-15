import type { Overlay } from "./types.ts";

/** `bunny dns`: the zone commands that take no zone are generated; the rest resolve `[domain]` by name or ID and are hand-written over these calls. */
export default [
  {
    api: "core",
    commands: {
      DnsZonePublic_CheckAvailability: "dns zone check-availability",
    },
    calls: {
      DnsZonePublic_Index: "dns.zone.list",
      DnsZonePublic_Index2: "dns.zone.get",
      DnsZonePublic_Add: "dns.zone.add",
      DnsZonePublic_Update: "dns.zone.update",
      DnsZonePublic_Delete: "dns.zone.delete",
      DnsZonePublic_Export: "dns.zone.export",
      GetDnsZoneStatisticsEndpoint_Statistics: "dns.zone.statistics",
      ManageDnsZoneDnsSecEndpoint_EnableDnsSecDnsZone: "dns.zone.dnssec-enable",
      ManageDnsZoneDnsSecEndpoint_DisableDnsSecDnsZone:
        "dns.zone.dnssec-disable",
      DnsZonePublic_AddRecord: "dns.record.add",
      DnsZonePublic_UpdateRecord: "dns.record.update",
      DnsZonePublic_DeleteRecord: "dns.record.delete",
    },
    dx: {
      "dns zone check-availability": {
        describe: "Check whether a domain can be added as a DNS zone.",
        positional: ["Name"],
        ask: ["Name"],
        spinner: "Checking",
        success: "{Name} can be added as a DNS zone.",
        examples: [
          [
            "$0 dns zone check-availability example.com",
            "Can example.com be added?",
          ],
        ],
      },
    },
  },
  {
    api: "compute",
    calls: {
      GetEdgeScriptByIdEndpoint_GetEdgeScriptById: "dns.scripts.get",
      ListEdgeScriptsEndpoint_ListEdgeScriptsByAccount: "dns.scripts.list",
      CreateEdgeScriptEndpoint_AddScript: "dns.scripts.create",
      UploadEdgeScriptCodeEndpoint_SetCode: "dns.scripts.upload",
      PublishEdgeScriptReleaseEndpoint_Publish: "dns.scripts.publish",
    },
  },
] satisfies ReadonlyArray<Overlay>;

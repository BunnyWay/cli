/**
 * Pull zones: their hostnames, and what makes one serve a storage zone's
 * files and run a script (its origin and two edge rules). A context of
 * its own, housed in this package until another family needs it. It
 * imports nothing from the scripting model or from the storage context,
 * and they nothing from it; a command joins them, and converts a script's
 * id and a storage zone's id into this context's own (`RuleScript`,
 * `StorageOriginId`).
 *
 * Its ports are `PullZoneHostnames` and `PullZones`, both over one core
 * client.
 */
// `attachedTo` is left out on purpose: an attached hostname comes from a use case that has just read the zone.
export {
  type AttachedHostname,
  type CertificateKey,
  CertificateNotIssued,
  type CertificateProvision,
  cnameTargetOf,
  type DomainName,
  domainNameFrom,
  HostnameId,
  HostnameNotOnZone,
  hostnameUrl,
  listedUrl,
  liveAddresses,
  PullZoneId,
  PullZoneNotFound,
  type RemovableHostname,
  removable,
  SystemHostnameNotRemovable,
  type ZoneHostname,
} from "./domain/hostname.ts";
export {
  derivedPullZoneName,
  named,
  originOf,
  PULL_ZONES_KEY,
  type PullZone,
  type PullZoneConsentReason,
  type PullZoneLack,
  type PullZoneName,
  PullZoneNameNotDerived,
  type PullZoneOrigin,
  PullZoneUnread,
  pullZoneNameFrom,
  type StorageOriginId,
  storageOriginIdFrom,
} from "./domain/pull-zone.ts";
export {
  RULE_KINDS,
  type RuleGuid,
  type RuleKind,
  type RulePlan,
  RuleReadOnly,
  type RuleScript,
  type RuleScriptId,
  type RuleStep,
  RuleUnreadable,
  ruleScriptFrom,
  ruleScriptIdFrom,
  type ScriptRule,
} from "./domain/script-rule.ts";
export { type PullZoneServices, pullZoneLayer } from "./live.ts";
export {
  PullZoneHostnames,
  type PullZoneHostnamesService,
} from "./ports/pull-zone-hostnames.ts";
export { PullZones, type PullZonesService } from "./ports/pull-zones.ts";
export {
  carryOutPullZone,
  PullZoneNotConsented,
  type PullZoneOutcome,
  PullZoneStopped,
  type PullZoneWrite,
} from "./usecases/carry-out-pull-zone.ts";
export {
  createPullZone,
  PullZoneCreatedUnread,
} from "./usecases/create-pull-zone.ts";
export {
  type AddedHostname,
  addHostname,
  enableSsl,
  findAttached,
  HostnameAddedZoneUnread,
  removeHostname,
} from "./usecases/hostnames.ts";
export { PullZonePlan, pullZonePlan } from "./usecases/plan-pull-zone.ts";
export {
  hostnamesOfZones,
  type UnreadableZone,
  type ZonesHostnames,
} from "./usecases/zone-hostnames.ts";

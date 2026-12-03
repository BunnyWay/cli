/**
 * Pull zones and their hostnames: a context of its own, housed in this
 * package until another family needs it. It imports nothing from the
 * scripting model, and the scripting model nothing from it; a command
 * joins the two.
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
export { type PullZoneServices, pullZoneLayer } from "./live.ts";
export {
  PullZoneHostnames,
  type PullZoneHostnamesService,
} from "./ports/pull-zone-hostnames.ts";
export {
  type AddedHostname,
  addHostname,
  enableSsl,
  findAttached,
  HostnameAddedZoneUnread,
  removeHostname,
} from "./usecases/hostnames.ts";
export {
  hostnamesOfZones,
  type UnreadableZone,
  type ZonesHostnames,
} from "./usecases/zone-hostnames.ts";

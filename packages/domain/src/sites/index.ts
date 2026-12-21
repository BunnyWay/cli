/**
 * The site's code. The object itself (its actions, fields, questions, the
 * SSD rule, the link file, and that `deploy` takes a local directory) is
 * data in generator/overlay/sites.ts → the IR. What data can't say is here:
 *
 * - `sites.create`: the storage zone's own create (zone, pull zone, domain),
 *   then edge rules, cache settings and the state file. `Incomplete` part-way.
 * - `sites.deploy`: maybe build, hash, upload what's new, record, point the
 *   edge rules at it, purge, record it as live. `Incomplete` part-way.
 * - `sites.deployments.*`: list, publish (the end of a deploy, alone: a
 *   rollback), delete and prune, through the state file.
 * - `sites.domains.*`: the pull zone's own domain steps, recording the site's
 *   production domain.
 * - `sites.build`, `sites.ci.init`: detect the framework (data in the model),
 *   run its build, or write its workflow.
 * - `sites.delete`: the pull zone, then the storage zone.
 * - `sites.status`, `sites.list`, `sites.choices`: a site is a storage zone
 *   whose state file names its pull zone, so finding one reads files.
 *
 * Its id is the storage zone's (`StorageZoneId`, registered by `storage/`),
 * and the region question reuses `storage.main-regions`.
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { SiteBuild } from "./model/builds.ts";
import { SiteWorkflow } from "./model/ci.ts";
import { DeployResult } from "./model/deploy.ts";
import { DeploysRemoved, Published, SiteDeploys } from "./model/deployments.ts";
import { SiteDomainChange, SiteDomains } from "./model/domains.ts";
import { Site, SiteDeleted, Sites } from "./model/site.ts";
import { buildSite, initCi } from "./usecases/builds.ts";
import { deploySite } from "./usecases/deploy.ts";
import { deleteDeploy, listDeploys, pruneDeploys, publishDeploy } from "./usecases/deployments.ts";
import { addDomain, listDomains, removeDomain } from "./usecases/domains.ts";
import { createSite, deleteSite, listSites, readSite, siteChoices } from "./usecases/site.ts";

export * from "./model/builds.ts";
export * from "./model/ci.ts";
export * from "./model/deploy.ts";
export * from "./model/deployments.ts";
export * from "./model/domains.ts";
export * from "./model/site.ts";
export { buildSite, initCi } from "./usecases/builds.ts";
export { deploySite } from "./usecases/deploy.ts";
export { deleteDeploy, listDeploys, pruneDeploys, publishDeploy } from "./usecases/deployments.ts";
export { addDomain, listDomains, removeDomain } from "./usecases/domains.ts";
export { createSite, deleteSite, listSites, readSite } from "./usecases/site.ts";

export const handlers: Handlers = {
  outputs: {
    Site,
    Sites,
    Deploy: DeployResult,
    SiteDeploys,
    Published,
    DeploysRemoved,
    SiteDomains,
    SiteDomainChange,
    SiteDeleted,
    SiteBuild,
    SiteWorkflow,
  },
  actions: {
    "sites.create": (_, __, input) => createSite(input),
    "sites.status": (_, id) => readSite(id),
    "sites.list": () => listSites,
    "sites.deploy": (_, id, input) => deploySite(id, input),
    "sites.build": (_, __, input) => buildSite(input),
    "sites.delete": (_, id, input) => deleteSite(id, input),
    "sites.deployments.list": (_, id) => listDeploys(id),
    "sites.deployments.publish": (_, id, input) => publishDeploy(id, input),
    "sites.deployments.delete": (_, id, input) => deleteDeploy(id, input),
    "sites.deployments.prune": (_, id, input) => pruneDeploys(id, input),
    "sites.domains.list": (_, id) => listDomains(id),
    "sites.domains.add": (_, id, input) => addDomain(id, input),
    "sites.domains.remove": (_, id, input) => removeDomain(id, input),
    "sites.ci.init": (_, id, input) => initCi(id, input),
  },
  choices: { "sites.choices": () => siteChoices },
};

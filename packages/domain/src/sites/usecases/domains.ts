/** A site's custom domains: the pull zone's own domain steps, and the production domain its state file records. */
import { Effect } from "effect";
import type { SitesDomainsAddInput, SitesDomainsRemoveInput } from "../../generated/inputs.ts";
import type { StorageZoneId } from "../../kernel/ids.ts";
import * as PullZones from "../../pullzones/index.ts";
import * as Storage from "../../storage/index.ts";
import { siteFromResources } from "../mapping.ts";
import { productionAfterAdd, type SiteDomainChange, type SiteDomains } from "../model/domains.ts";
import { facts, type Parts, readParts, ref, writeState } from "./state.ts";

/** A site's hostnames, and the one its URL uses. */
export const listDomains = (id: StorageZoneId) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const site = yield* siteFromResources(facts(parts.zone), parts.pullZone, parts.state);
    const domains: SiteDomains = { site: ref(parts), production: site.domain, hostnames: site.hostnames };
    return domains;
  });

/** Record the site's production domain in its state file, when it changes. */
const recordDomain = (parts: Parts, domain: string | null) =>
  (parts.state.domain ?? null) === domain
    ? Effect.void
    : Effect.suspend(() => {
        const { domain: _, ...rest } = parts.state;
        return writeState(Storage.zoneAddress(parts.zone), domain === null ? rest : { ...rest, domain });
      });

/**
 * Add a custom domain: the pull zone's own steps (`connectDomain`: the
 * hostname, DNS waited for, a free certificate). The site's first custom
 * domain becomes its production URL, recorded as soon as the hostname is on
 * the pull zone, so a wait that gives up still leaves it recorded.
 */
export const addDomain = (id: StorageZoneId, input: SitesDomainsAddInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const hostname = PullZones.normalHostname(input.hostname);
    const production = productionAfterAdd(parts.state.domain ?? null, hostname);
    const setup = yield* PullZones.connectDomain(parts.pullZoneId, hostname, {
      certificate: input.ssl,
      wait: input.wait,
      forceSsl: input.forceSsl,
      retry: `bunny sites domains add ${hostname} --site ${id}`,
    }).pipe(
      Effect.tapError((error) =>
        error._tag === "Incomplete" ? Effect.ignore(recordDomain(parts, production)) : Effect.void,
      ),
    );
    yield* recordDomain(parts, production);
    const nothingLive =
      parts.state.current === undefined
        ? ["Nothing is published yet, so it answers 404 until `bunny sites deploy`"]
        : [];
    const change: SiteDomainChange = {
      site: ref(parts),
      hostname: setup.hostname,
      production,
      setup: {
        cname: setup.cname,
        added: setup.added,
        dns: setup.dns,
        certificate: setup.certificate,
        forceSsl: setup.forceSsl,
      },
      next: [...setup.next, ...nothingLive],
    };
    return change;
  });

/** Remove a custom domain. If it was the production URL, the site's URL goes back to its system hostname. */
export const removeDomain = (id: StorageZoneId, input: SitesDomainsRemoveInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const { hostname, removed } = yield* PullZones.disconnectDomain(parts.pullZoneId, input.hostname);
    const production = parts.state.domain === hostname ? null : (parts.state.domain ?? null);
    yield* recordDomain(parts, production);
    const change: SiteDomainChange = { site: ref(parts), hostname, production, removed, next: [] };
    return change;
  });

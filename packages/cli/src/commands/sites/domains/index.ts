import { Effect } from "effect";
import { type SiteContext, writeRemoteState } from "@/commands/sites/api.ts";
import { selectSite } from "@/commands/sites/interactive.ts";
import { coreClientFor, refuse } from "@/commands/sites/runtime.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { errorMessage } from "@/core/errors.ts";
import {
  hostnameTarget,
  type SetupFailure,
  setupFailureMessage,
  setupHostname,
} from "@/core/hostnames/flow.ts";
import {
  addHostname,
  type CoreClient,
  fetchPullZoneHostnames,
  normalizeHostname,
} from "@/core/hostnames/index.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs } from "@/core/types.ts";

/** The `[site]` positional every `sites domains` command ends with. */
export const domainSitePositional = positional.string(
  "site",
  "Site name or storage zone ID (uses the linked site if omitted)",
);

export interface DomainTargetArgs {
  site?: string;
}

/** The domain given, normalized; empty is refused before anything is asked. */
export const domainGiven = (domain: string | undefined) => {
  const hostname = normalizeHostname(domain ?? "");
  return hostname ? Effect.succeed(hostname) : refuse("A domain is required.");
};

/** The site a `sites domains` command acts on. Only `remove` passes --force, so add/ssl/list keep the picker. */
export const targetSite = (
  args: GlobalArgs & DomainTargetArgs & { force?: boolean },
) =>
  Effect.gen(function* () {
    const { coreClient } = yield* coreClientFor(args);
    const { site } = yield* selectSite(coreClient, {
      site: args.site,
      link: false,
      output: args.output,
      force: args.force === true,
    });
    return { site, coreClient, pullZoneId: site.state.pullZoneId };
  });

/** Copy-paste hints keep the site the user targeted. */
export const siteSuffix = (args: DomainTargetArgs) =>
  args.site != null ? ` ${args.site}` : "";

/** Persist the site's production domain in the remote state (best-effort; rolls back the in-memory value on failure so the recorded value always reflects a successful write). */
export async function recordSiteDomain(
  site: SiteContext,
  domain: string | undefined,
): Promise<void> {
  const previous = site.state.domain;
  try {
    site.state.domain = domain;
    site.etag = await writeRemoteState(site.connection, site.state, site.etag);
  } catch (err) {
    site.state.domain = previous;
    logger.warn(`Couldn't update the site state: ${errorMessage(err)}`);
  }
}

// Full custom-domain setup for a site (used by `sites create --domain` and deploy's first-run offer): interactive runs get the DNS-wait/SSL flow, JSON runs just attach and report.
export const setupSiteDomain = (opts: {
  coreClient: CoreClient;
  site: SiteContext;
  domain: string;
  interactive: boolean;
  verbose: boolean;
  json?: boolean;
}) =>
  Effect.gen(function* () {
    const { coreClient, site, domain } = opts;
    const pullZoneId = site.state.pullZoneId;
    const name = site.state.name;

    let attached: boolean;
    if (opts.json) {
      yield* fromLegacy(() => addHostname(coreClient, pullZoneId, domain));
      attached = true;
    } else {
      yield* setupHostname({
        ...hostnameTarget(pullZoneId, domain),
        sslHint: `bunny sites domains ssl ${domain} ${name}`,
        retryHint: `bunny sites domains add ${domain} ${name}`,
        interactive: opts.interactive,
        verbose: opts.verbose,
        linkDirectory: false,
      });
      // setupHostname's return means "certificate issued", not "attached", so read the zone: a domain that never attached must not be recorded as the production URL.
      const hostnames = yield* Effect.orElseSucceed(
        fromLegacy(() => fetchPullZoneHostnames(coreClient, pullZoneId)),
        () => null,
      );
      attached =
        hostnames?.some(
          (h) => (h.Value ?? "").toLowerCase() === domain.toLowerCase(),
        ) ?? false;
    }

    if (attached) yield* Effect.promise(() => recordSiteDomain(site, domain));
  });

/** A failed domain setup in one sentence, for a command that reports it and goes on. */
export const siteDomainFailure = <A, R>(
  effect: Effect.Effect<A, SetupFailure, R>,
): Effect.Effect<string | undefined, never, R> =>
  effect.pipe(
    Effect.match({
      onFailure: setupFailureMessage,
      onSuccess: () => undefined,
    }),
    Effect.catchAllDefect((defect) => Effect.succeed(errorMessage(defect))),
  );

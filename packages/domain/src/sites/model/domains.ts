/** A site's custom domains, and which is its production URL. */
import { Schema } from "effect";
import { Hostname, SiteRef } from "./site.ts";

/** A site's hostnames, and which is its production URL. */
export const SiteDomains = Schema.Struct({
  site: SiteRef,
  /** The custom domain the site's URL uses, if any. */
  production: Schema.NullOr(Schema.String),
  hostnames: Schema.Array(Hostname),
});
export type SiteDomains = typeof SiteDomains.Type;

/** A domain added to or removed from a site, and the site's production URL after. */
export const SiteDomainChange = Schema.Struct({
  site: SiteRef,
  hostname: Schema.NonEmptyString,
  production: Schema.NullOr(Schema.String),
  /** For `add`: the domain's setup, from the pull zone's own steps. */
  setup: Schema.optionalKey(
    Schema.Struct({
      cname: Schema.String,
      added: Schema.Boolean,
      dns: Schema.Literals(["pointing", "not-checked"]),
      certificate: Schema.Literals(["issued", "pending", "not-requested"]),
      forceSsl: Schema.Boolean,
    }),
  ),
  /** For `remove`: false when the pull zone didn't have it. */
  removed: Schema.optionalKey(Schema.Boolean),
  next: Schema.Array(Schema.String),
});
export type SiteDomainChange = typeof SiteDomainChange.Type;

/** The production URL after adding a domain: the first custom one becomes it; a wildcard never does. */
export const productionAfterAdd = (production: string | null, hostname: string) =>
  production ?? (hostname.startsWith("*.") ? null : hostname);

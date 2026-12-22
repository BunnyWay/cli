/** `sites ci init`: the GitHub Actions workflow that deploys a site, as `@bunny.net/framework-detector` writes it. */
import { Schema } from "effect";
import { SiteRef } from "./site.ts";

export { renderSitesWorkflow, SITES_WORKFLOW_PATH } from "@bunny.net/framework-detector";

/** What `sites ci init` wrote. */
export const SiteWorkflow = Schema.Struct({
  site: SiteRef,
  path: Schema.String,
  framework: Schema.String,
  packageManager: Schema.String,
  directory: Schema.String,
  next: Schema.Array(Schema.String),
});
export type SiteWorkflow = typeof SiteWorkflow.Type;

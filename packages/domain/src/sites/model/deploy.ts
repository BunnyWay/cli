/** A deploy: what `sites deploy` answers, and the pure rules it follows (what ships, its id, where it goes). */
import { Schema } from "effect";
import { StorageZoneId } from "../../kernel/ids.ts";
import { SiteBuild } from "./builds.ts";
import { Deploy, type DeploySource, type NotFound } from "./site.ts";

export const DeployResult = Schema.Struct({
  site: Schema.Struct({ id: StorageZoneId, name: Schema.NonEmptyString }),
  deploy: Deploy,
  /** Files sent this time: none when these exact bytes were already uploaded. */
  uploaded: Schema.Int,
  url: Schema.NullOr(Schema.String),
  /** What was live before, for a rollback. */
  previous: Schema.NullOr(Schema.String),
  /**
   * Whether the edge was seen serving it: `serving`; `unconfirmed` when it
   * wasn't within the wait (another storage-origin rule may keep an older
   * deploy live); `not-checked` with `--no-wait`.
   */
  edge: Schema.Literals(["serving", "unconfirmed", "not-checked"]),
  /** The build that ran first, with `--build`. */
  build: Schema.optionalKey(SiteBuild),
});
export type DeployResult = typeof DeployResult.Type;

/** Dotfiles and `node_modules` are tooling, not content; `.well-known` is content a site must serve. */
export const ships = (path: string) =>
  path
    .split("/")
    .every((segment) => segment === ".well-known" || !(segment.startsWith(".") || segment === "node_modules"));

/** A lone root `index.html` next to scripts is what a client-routed app builds to; static generators emit a page per route. */
export const looksLikeSpa = (paths: ReadonlyArray<string>) => {
  const html = paths.filter((path) => /\.html?$/i.test(path));
  return html.length === 1 && html[0] === "index.html" && paths.some((path) => /\.m?js$/i.test(path));
};

/**
 * What a path with no file gets. `spa` asked for needs a root `index.html`;
 * a built `404.html` beats the SPA guess, which only applies when `spa`
 * wasn't answered either way. Returns the problem as a string.
 */
export const notFoundMode = (
  paths: ReadonlyArray<string>,
  spa: boolean | undefined,
): NotFound | null | { readonly problem: string } => {
  const hasIndex = paths.includes("index.html");
  if (spa === true) return hasIndex ? "spa" : { problem: "--spa needs an index.html at the root of the directory" };
  const has404 = paths.includes("404.html");
  if (spa === undefined && hasIndex && !has404 && looksLikeSpa(paths)) return "spa";
  return has404 ? "404" : null;
};

/** The order files are hashed in: by UTF-16 code unit, not locale, so every machine (and the real CLI) agrees. */
export const contentHashInput = (files: ReadonlyArray<{ readonly path: string; readonly sha256: string }>) =>
  [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => `${file.path}\0${file.sha256.toLowerCase()}\n`)
    .join("");

/** The live deploy becomes `id`; what was live becomes the rollback target. */
export const promoted = (live: string | null, previous: string | null, id: string) => ({
  live: id,
  previous: live !== null && live !== id ? live : previous,
});

/** How long to wait for the edge to serve a new deploy, and how often to look: the real CLI's, with backoff. */
export const EDGE_WAIT = {
  timeout: "20 seconds",
  interval: "1 second",
  backoff: 1.5,
  maxInterval: "3 seconds",
  // Config reaches the edge in ~5s buckets: once one node serves the deploy, give the rest until here
  // before the second purge, so a lagging node can't cache the outgoing deploy's files again.
  minimum: "7500 millis",
} as const;

/** A deploy's id, where it came from, and the provenance kept with it. */
export interface DeployIdentity {
  readonly id: string;
  readonly source: DeploySource;
  /** The short sha of the commit, whenever the directory is in a git repository. */
  readonly gitSha?: string;
  /** Only when it's in one and differs from that commit. */
  readonly dirty?: boolean;
}

/** The length of a git deploy id: the real CLI's `git rev-parse --short=8`. */
export const SHORT_SHA = 8;

/**
 * The real CLI's rule: `--deploy-id` when given; else the commit's short sha
 * when the directory is in a clean git repository; else the content hash.
 * The sha is kept for provenance whatever the id is.
 */
export const deployIdentity = (
  contentHash: string,
  custom: string | undefined,
  git: { readonly sha: string; readonly dirty: boolean } | undefined,
): DeployIdentity => {
  const gitSha = git?.sha.slice(0, SHORT_SHA).toLowerCase();
  const provenance = git ? { gitSha, ...(git.dirty ? { dirty: true } : {}) } : {};
  if (custom !== undefined) return { id: custom, source: "custom", ...provenance };
  if (git && !git.dirty && gitSha) return { id: gitSha, source: "git", gitSha };
  return { id: contentHash, source: "content", ...provenance };
};

/**
 * Where a deploy goes, given the site's deploys: onto one already holding
 * these exact files (nothing uploaded), or under its own id. An id already
 * holding other files is replaced (a rebuild at the same commit), unless
 * it's live or the rollback target (its files are being served, or would be)
 * or it was named by hand (the name is the person's, so they choose another).
 */
export const deployTarget = (
  deploys: ReadonlyArray<{ readonly id: string; readonly contentHash: string }>,
  identity: DeployIdentity,
  contentHash: string,
  live: string | null,
  previous: string | null,
): { readonly id: string; readonly reuse: boolean } | { readonly problem: string } => {
  const custom = identity.source === "custom";
  const same = deploys.find((deploy) => deploy.contentHash === contentHash && (!custom || deploy.id === identity.id));
  if (same) return { id: same.id, reuse: true };
  if (deploys.some((deploy) => deploy.id === identity.id)) {
    const role = identity.id === live ? "live" : identity.id === previous ? "the rollback target" : undefined;
    if (role) {
      return {
        problem: `Deploy ${identity.id} is ${role}, and these files differ from what it holds: name this one with --deploy-id`,
      };
    }
    if (custom) {
      return {
        problem: `Deploy ${identity.id} already exists with other files: name this one differently with --deploy-id`,
      };
    }
  }
  return { id: identity.id, reuse: false };
};

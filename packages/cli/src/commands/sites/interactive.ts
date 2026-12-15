import { Effect } from "effect";
import {
  type CoreClient,
  fetchStorageZone,
  resolveStorageZone,
} from "@/commands/storage/api.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import { fetchSites, type SiteContext, siteContextFromZone } from "./api.ts";
import { loadSiteConfig } from "./config.ts";
import { SITES_MANIFEST, type SiteManifest } from "./constants.ts";
import { answered, canPrompt, refuse, step } from "./runtime.ts";

const ARG_SITE_DESCRIPTION =
  "Site name or storage zone ID (uses the linked site if omitted)";
const ARG_LINK_DESCRIPTION =
  "Link this directory to the site (prompted when picking one; --no-link never links)";

/** Args read by {@link selectSite}. */
export interface SiteSelectorArgs {
  site?: string;
  link?: boolean;
}

/** Trailing `[site]` positional. Pair with `command: "... [site]"`. */
export const sitePositional = positional.string("site", ARG_SITE_DESCRIPTION);

/** `--site`, for commands whose positionals are taken. */
export const siteOption = flag.string("site", ARG_SITE_DESCRIPTION);

/** `--link`. Only for commands that run {@link SelectedSite.offerLink}; elsewhere the flag would parse and do nothing. */
export const linkOption = flag.boolean("link", ARG_LINK_DESCRIPTION);

// Resolve a ref to a site: a storage zone ID/name directly, else by site name (zone names carry a random suffix, so the site name usually isn't one).
async function contextFromRef(
  client: CoreClient,
  ref: string,
): Promise<SiteContext> {
  let zone: Awaited<ReturnType<typeof resolveStorageZone>> | undefined;
  try {
    zone = await resolveStorageZone(client, ref);
  } catch {
    zone = undefined;
  }
  if (zone) {
    const context = await siteContextFromZone(zone);
    if (context) return context;
  }

  const matches = (await fetchSites(client)).filter(
    (s) => s.state.name.toLowerCase() === ref.toLowerCase(),
  );
  if (matches.length > 1) {
    throw new UserError(
      `Multiple sites are named "${ref}".`,
      "Pass the storage zone ID instead (see `bunny sites list`).",
    );
  }
  if (matches[0]) return matches[0];

  if (zone) {
    throw new UserError(
      `Storage zone "${zone.Name}" is not a bunny site.`,
      `Import it with \`bunny sites create <name> --from-zone ${zone.Id}\`, or create a new one with \`bunny sites create <name>\`.`,
    );
  }
  throw new UserError(
    `No site found for "${ref}".`,
    "Run `bunny sites list` to see your sites, or create one with `bunny sites create <name>`.",
  );
}

export interface SelectedSite {
  site: SiteContext;
  // Offer to link the directory to the site: prompts for a picked site, a no-op otherwise (an explicit `--link` is already applied by then), so commands can always run it.
  offerLink: Effect.Effect<void, never, Prompt | Output>;
}

/** Point `.bunny/site.json` at a site. */
export function saveSiteLink(state: { storageZoneId: number; name: string }) {
  saveManifest<SiteManifest>(SITES_MANIFEST, {
    id: state.storageZoneId,
    name: state.name,
  });
}

const linkDirectory = (site: SiteContext, output: OutputFormat) =>
  Effect.gen(function* () {
    saveSiteLink(site.state);
    // A JSON consumer reads the result from the payload, not from a log line.
    if (output !== "json") {
      yield* (yield* Output).success(
        `Linked to ${site.state.name} (${site.state.storageZoneId}).`,
      );
    }
  });

/** Resolve the site a command acts on, in precedence order: explicit ref, `.bunny/site.json`, `sites.name` in bunny.jsonc, interactive picker (non-interactive runs fail with a hint instead of hanging). `offerCreate` (deploy only) adds a "new site" branch returning a ready, already-linked context. Destructive commands pass their `--force` to opt out of the picker. */
export const selectSite = <E = never, R = never>(
  client: CoreClient,
  args: SiteSelectorArgs & {
    output: OutputFormat;
    force?: boolean;
    offerCreate?: Effect.Effect<SiteContext, E, R>;
  },
) =>
  Effect.gen(function* () {
    const noLink: SelectedSite["offerLink"] = Effect.void;
    // An explicit `--link` is applied during resolution rather than deferred: commands return from their `--output json` branch before offerLink would run. `--no-link` never links.
    const linked = (site: SiteContext) =>
      Effect.gen(function* () {
        if (args.link === true) yield* linkDirectory(site, args.output);
        return { site, offerLink: noLink } satisfies SelectedSite;
      });

    if (args.site) {
      const ref = args.site;
      const site = yield* step("Resolving site...", () =>
        contextFromRef(client, ref),
      );
      return yield* linked(site);
    }

    const manifest = loadManifest<SiteManifest>(SITES_MANIFEST);
    if (manifest.id) {
      const id = manifest.id;
      const context = yield* step("Loading linked site...", async () =>
        siteContextFromZone(await fetchStorageZone(client, id)),
      );
      if (!context) {
        return yield* refuse(
          `The linked storage zone ${id} is no longer a bunny site.`,
          "Run `bunny sites unlink`, then link or create a site.",
        );
      }
      return { site: context, offerLink: noLink } satisfies SelectedSite;
    }

    const configured = (yield* fromLegacy(() => loadSiteConfig()))?.config.name;
    if (configured) {
      const site = yield* step(
        `Resolving site "${configured}" from bunny.jsonc...`,
        () => contextFromRef(client, configured),
      );
      return yield* linked(site);
    }

    // `--force` skips the confirmation too, so picking a site from a list would act on it unprompted.
    if (args.force || !(yield* canPrompt(args.output))) {
      return yield* refuse(
        "No site specified and no linked site found.",
        "Pass a site name or run `bunny sites link`.",
      );
    }

    const sites = yield* step("Fetching sites...", () => fetchSites(client));
    const prompt = yield* Prompt;

    // Deploy offers to create a site here; other commands only pick an existing one.
    if (args.offerCreate) {
      if (sites.length === 0) {
        return {
          site: yield* args.offerCreate,
          offerLink: noLink,
        } satisfies SelectedSite;
      }
      const mode = yield* answered(
        prompt.select({
          message: "Deploy to:",
          choices: [
            { title: "A new site", value: "new" as const },
            { title: "An existing site", value: "existing" as const },
          ],
          initial: 0,
        }),
        "A site is required.",
      );
      if (mode === "new") {
        return {
          site: yield* args.offerCreate,
          offerLink: noLink,
        } satisfies SelectedSite;
      }
    } else if (sites.length === 0) {
      return yield* refuse(
        "No sites found in your account.",
        "Create one with `bunny sites create <name>`.",
      );
    }

    const summary = yield* answered(
      prompt.select({
        message: "Select a site:",
        choices: sites.map((s) => ({
          title: `${s.state.name} (${s.state.storageZoneId})`,
          value: s,
        })),
      }),
      "A site is required.",
    );

    // Re-read after the pick: the list is stale by the time a human answers, and destructive commands act on it.
    const context = yield* fromLegacy(() =>
      siteContextFromZone(summary.storageZone),
    );
    if (!context) {
      return yield* refuse(`Site "${summary.state.name}" could not be loaded.`);
    }

    // A picked site is prompted about at the end of the command, unless --link/--no-link already settled it.
    if (args.link !== undefined) return yield* linked(context);

    const offerLink: SelectedSite["offerLink"] = Effect.gen(function* () {
      const yes = yield* (yield* Prompt).offer({
        message: `Link this directory to ${context.state.name}?`,
      });
      if (yes) yield* linkDirectory(context, args.output);
    });
    return { site: context, offerLink } satisfies SelectedSite;
  });

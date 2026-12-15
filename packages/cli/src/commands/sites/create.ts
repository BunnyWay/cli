import { Effect } from "effect";
import { type CoreClient, resolveStorageZone } from "@/commands/storage/api.ts";
import {
  ZONE_TIER_CHOICES,
  type ZoneTierChoice,
  zoneTierChoice,
  zoneTierLabel,
} from "@/commands/storage/constants.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { errorMessage } from "@/core/errors.ts";
import { examplesUrl } from "@/core/examples.ts";
import { formatKeyValue } from "@/core/format.ts";
import { normalizeHostname } from "@/core/hostnames/index.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { importSite, planSiteImport, type SiteContext } from "./api.ts";
import {
  gitTopLevel,
  hasGitHubOrigin,
  offerGitHubSecret,
  printWorkflowInstructions,
  scaffoldSitesWorkflow,
} from "./ci/scaffold.ts";
import { loadSiteConfig } from "./config.ts";
import { isValidSiteName } from "./constants.ts";
import { setupSiteDomain } from "./domains/index.ts";
import { saveSiteLink } from "./interactive.ts";
import { createSiteWithProgress, promptSiteName } from "./provision.ts";
import { canPrompt, coreClientFor, refuse, sites, step } from "./runtime.ts";

interface CreateArgs {
  name?: string;
  region?: string;
  tier?: ZoneTierChoice;
  domain?: string;
  link?: boolean;
  fromZone?: string;
  force?: boolean;
}

// Attach a custom production domain to a just-created site; never fails (the site already exists and the domain can be retried via `sites domains add`).
const attachDomainToCreatedSite = (opts: {
  coreClient: CoreClient;
  site: SiteContext;
  domain: string;
  interactive: boolean;
  verbose: boolean;
  json?: boolean;
}): Effect.Effect<{ error?: string }> =>
  Effect.promise(() =>
    setupSiteDomain(opts).then(
      () => ({}),
      (err: unknown) => ({ error: errorMessage(err) }),
    ),
  );

// Adopt an existing storage zone and its pull zone as a site, keeping its hostnames; routing and caching only change on the first deploy.
const importExistingZone = (opts: {
  coreClient: CoreClient;
  args: CreateArgs & GlobalArgs;
  fromZone: string;
  siteName?: string;
}) =>
  Effect.gen(function* () {
    const { coreClient, args } = opts;
    const { output: format } = args;
    const output = yield* Output;
    const interactive = yield* canPrompt(format);
    if (args.region || args.tier || args.domain) {
      return yield* refuse(
        "--region, --tier and --domain don't apply to --from-zone.",
        "The zone keeps its region, tier and hostnames; add another domain later with `bunny sites domains add`.",
      );
    }

    const storageZone = yield* fromLegacy(() =>
      resolveStorageZone(coreClient, opts.fromZone),
    );
    const zoneName = (storageZone.Name ?? "").toLowerCase();
    const name = yield* promptSiteName(
      opts.siteName ?? (isValidSiteName(zoneName) ? zoneName : undefined),
      interactive,
      "Pass one: bunny sites create <name> --from-zone <zone>.",
    );

    const plan = yield* step("Checking storage zone...", () =>
      planSiteImport({ coreClient, storageZone, name }),
    );
    const hostnames = (plan.pullZone.Hostnames ?? [])
      .map((h) => h.Value)
      .filter((v): v is string => !!v);

    yield* requireConfirmable(args, {
      message: "Importing a storage zone needs a confirmation prompt.",
      hint: "Pass --force to import without prompting.",
    });
    if (format !== "json") {
      yield* output.log(
        `Import storage zone "${storageZone.Name}" (${storageZone.Id}) as site "${name}":`,
      );
      yield* output.log();
      yield* output.log(
        formatKeyValue(
          [
            { key: "Pull zone", value: String(plan.pullZone.Id) },
            { key: "Hostnames", value: hostnames.join(", ") || "-" },
            {
              key: "Root entries",
              value: `${plan.rootEntries} (served until the first deploy, then kept in storage unserved)`,
            },
            ...(plan.foreignRules > 0
              ? [
                  {
                    key: "Other edge rules",
                    value: `${plan.foreignRules} (left in place; check they don't conflict)`,
                  },
                ]
              : []),
          ],
          format,
        ),
      );
      yield* output.log();
      yield* output.dim(
        "  Requests under /_bunny/ and /deploys/ (at any depth) are blocked from now. Everything else is unchanged until the first deploy, which switches the pull zone to sites routing and caching (30-day edge cache, browsers revalidate HTML).",
      );
      yield* output.log();
    }
    const confirmed = args.force
      ? true
      : yield* (yield* Prompt).gate({ message: "Import it?", initial: true });
    if (!confirmed) {
      yield* output.log("Import cancelled.");
      return undefined;
    }

    const state = yield* step("Importing...", () =>
      importSite({ coreClient, plan, name }),
    );
    if (args.link !== false) saveSiteLink(state);

    if (format !== "json") {
      yield* output.success(
        `Imported "${storageZone.Name}" as site "${name}".`,
      );
      yield* output.log();
      yield* output.dim(
        "  Go live on the existing hostnames:  bunny sites deploy <dir>",
      );
      yield* output.dim(
        "  Deploy from GitHub Actions:         bunny sites ci init",
      );
      yield* output.dim(
        `  Examples:                           ${examplesUrl("sites")}`,
      );
    }
    return {
      name,
      storageZoneId: state.storageZoneId,
      pullZoneId: state.pullZoneId,
      hostnames,
      imported: true,
      linked: args.link !== false,
    };
  });

// Create a static site: a storage zone (files) and a pull zone (CDN) whose edge rules serve the published deploy dir; state lives at `_bunny/site.json` in the storage zone.
export const sitesCreateLeaf = toLeaf(
  sites.nativeFlow<CreateArgs>()({
    command: "create [name]",
    describe: "Create a new static site.",
    examples: [
      [
        "$0 sites create",
        "Use `sites.name` from bunny.jsonc, else prompt (directory-name suggestion)",
      ],
      [
        "$0 sites create my-site",
        "Create a site served at sites-my-site-<suffix>.b-cdn.net",
      ],
      [
        "$0 sites create my-site --domain example.com",
        "Create and attach a custom domain",
      ],
      ["$0 sites create my-site --region NY", "Store files in New York"],
      [
        "$0 sites create my-site --no-link",
        "Create without linking this directory",
      ],
      [
        "$0 sites create my-site --tier ssd",
        "Store files on the Edge (SSD) tier (always DE)",
      ],
      [
        "$0 sites create my-site --from-zone my-zone",
        "Import an existing storage zone and its pull zone, keeping its hostnames",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { output: format, verbose } = args;
        const output = yield* Output;
        const interactive = yield* canPrompt(format);

        // `sites.name` is how every other sites command resolves the site, so create takes it as the name too.
        const loadedConfig = yield* fromLegacy(() => loadSiteConfig());
        const siteConfig = loadedConfig?.config;
        const configRoot = loadedConfig?.root;

        if (args.fromZone) {
          const { coreClient } = yield* coreClientFor(args);
          return yield* importExistingZone({
            coreClient,
            args,
            fromZone: args.fromZone,
            siteName: args.name ?? siteConfig?.name,
          });
        }
        if (args.force) {
          return yield* refuse(
            "--force only applies to --from-zone.",
            "Creating a new site has no confirmation to skip; drop --force.",
          );
        }
        const name = yield* promptSiteName(
          args.name ?? siteConfig?.name,
          interactive,
        );
        if (!args.name && siteConfig?.name && format !== "json") {
          yield* output.info(`Using site name "${name}" from bunny.jsonc.`);
        }

        const domain = args.domain ? normalizeHostname(args.domain) : undefined;

        const { config, coreClient } = yield* coreClientFor(args);
        const result = yield* createSiteWithProgress({
          coreClient,
          name,
          region: args.region,
          tier: args.tier,
        });
        if (args.link !== false) saveSiteLink(result.state);

        if (format === "json") {
          // --domain is attached non-interactively; a failure is reported but doesn't fail the create.
          const attach = domain
            ? yield* attachDomainToCreatedSite({
                coreClient,
                site: result,
                domain,
                interactive: false,
                verbose,
                json: true,
              })
            : undefined;
          const domainError = attach?.error;
          return {
            name,
            storageZoneId: result.state.storageZoneId,
            pullZoneId: result.state.pullZoneId,
            hostname: result.systemHostname ?? null,
            tier: zoneTierChoice(result.storageZone),
            domain: domain ?? null,
            linked: args.link !== false,
            ...(domainError ? { domainError } : {}),
          };
        }

        yield* output.success(`Created site "${name}".`);
        yield* output.log();
        yield* output.log(
          formatKeyValue(
            [
              { key: "Site", value: name },
              {
                key: "Storage zone",
                value: String(result.state.storageZoneId),
              },
              {
                key: "Storage tier",
                value: zoneTierLabel(result.storageZone, "long"),
              },
              { key: "Pull zone", value: String(result.state.pullZoneId) },
              ...(result.systemHostname
                ? [{ key: "URL", value: `https://${result.systemHostname}` }]
                : []),
            ],
            format,
          ),
        );

        // Custom domain: --domain flag, or offer one interactively (mirrors `scripts create`).
        let chosenDomain = domain;
        if (!chosenDomain && interactive) {
          yield* output.log();
          const value = yield* Effect.orElseSucceed(
            (yield* Prompt).text({
              message: "Custom domain (leave blank to skip):",
            }),
            () => "",
          );
          chosenDomain = normalizeHostname(value) || undefined;
        }
        if (chosenDomain) {
          yield* output.log();
          const { error: domainError } = yield* attachDomainToCreatedSite({
            coreClient,
            site: result,
            domain: chosenDomain,
            interactive,
            verbose,
          });
          if (domainError) {
            yield* output.warn(
              `Couldn't finish setting up ${chosenDomain}: ${domainError}`,
            );
            yield* output.dim(
              `  Retry later: bunny sites domains add ${chosenDomain} ${name}`,
            );
          }
        }

        // GitHub deployments: offer the workflow scaffold when this is a GitHub repo.
        if (interactive) {
          const root = yield* fromLegacy(() => gitTopLevel(process.cwd()));
          if (root && (yield* fromLegacy(() => hasGitHubOrigin(root)))) {
            yield* output.log();
            const setup = yield* (yield* Prompt).offer({
              message: "Set up GitHub deployments (push to main goes live)?",
              initial: true,
            });
            if (setup) {
              const scaffold = yield* scaffoldSitesWorkflow({
                site: name,
                root,
                projectRoot: configRoot,
                interactive: true,
                dir: siteConfig?.dir,
                build: siteConfig?.build,
              });
              if (scaffold) {
                yield* output.success(
                  `Wrote ${scaffold.path} (${scaffold.preset.label}, deploys ${scaffold.dir}).`,
                );
                yield* offerGitHubSecret({
                  apiKey: config.apiKey,
                  root,
                  interactive,
                });
              }
            } else {
              yield* printWorkflowInstructions(name, root, {
                root: configRoot,
                ...siteConfig,
              });
            }
          }
        }

        yield* output.log();
        yield* output.dim("  Deploy your site:  bunny sites deploy <dir>");
        yield* output.dim(`  Examples:          ${examplesUrl("sites")}`);
        return undefined;
      }),
    json: (document) => document,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string(
        "name",
        "Site name; the storage zone, pull zone, and b-cdn.net subdomain become sites-<name>-xxxxxx (defaults to `sites.name` in bunny.jsonc, else prompted)",
      ),
    },
    flags: {
      // No default: an omitted --region must stay undefined so resuming a half-created zone in another region isn't rejected as a mismatch.
      region: flag.string(
        "region",
        "Main storage region code (e.g. DE, NY, LA; default DE)",
      ),
      tier: {
        ...flag.string(
          "tier",
          "Storage tier for the site's files: hdd (Standard) or ssd (Edge, always DE)",
        ),
        choices: ZONE_TIER_CHOICES,
      },
      domain: flag.string(
        "domain",
        "Custom production domain to attach (offered interactively when omitted)",
      ),
      link: flag.boolean(
        "link",
        "Link this directory to the new site (default: true). Use --no-link to skip.",
      ),
      fromZone: flag.string(
        "from-zone",
        "Import an existing storage zone (name or ID) and its pull zone instead of creating new ones",
      ),
      force: flag.boolean(
        "force",
        "With --from-zone: import without the confirmation prompt",
        { alias: "f" },
      ),
    },
  },
);

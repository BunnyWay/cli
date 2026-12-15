import { Effect } from "effect";
import { loadSiteConfig } from "@/commands/sites/config.ts";
import {
  linkOption,
  type SiteSelectorArgs,
  selectSite,
  siteOption,
} from "@/commands/sites/interactive.ts";
import { canPrompt, coreClientFor, sites } from "@/commands/sites/runtime.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { FRAMEWORK_PRESETS } from "./frameworks.ts";
import {
  gitTopLevel,
  hasGitHubOrigin,
  offerGitHubSecret,
  scaffoldSitesWorkflow,
} from "./scaffold.ts";

interface CiInitArgs extends SiteSelectorArgs {
  framework?: string;
  force?: boolean;
}

// Scaffold `.github/workflows/bunny-sites.yml` via the BunnyWay/actions deploy-site action: pushes to main go live, and `workflow_dispatch` redeploys on demand.
export const sitesCiInitLeaf = toLeaf(
  sites.nativeFlow<CiInitArgs>()({
    command: "init",
    describe: "Add a GitHub Actions workflow that deploys this site.",
    examples: [
      ["$0 sites ci init", "Detect the framework and write the workflow"],
      ["$0 sites ci init --framework astro", "Skip detection"],
      [
        "$0 sites ci init --site my-site --force",
        "Overwrite an existing workflow",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { output: format } = args;
        const interactive = yield* canPrompt(format);
        const output = yield* Output;

        const { config, coreClient } = yield* coreClientFor(args);
        const { site, offerLink } = yield* selectSite(coreClient, {
          site: args.site,
          link: args.link,
          output: format,
        });
        const name = site.state.name;

        const root =
          (yield* fromLegacy(() => gitTopLevel(process.cwd()))) ??
          process.cwd();
        if (
          format !== "json" &&
          !(yield* fromLegacy(() => hasGitHubOrigin(root)))
        ) {
          yield* output.dim(
            "  No GitHub origin remote detected; writing the workflow anyway.",
          );
        }

        // `sites.dir`/`sites.build` are what a local deploy uses, so the workflow follows them, relative to the bunny.jsonc directory they resolve against.
        const siteConfig = yield* fromLegacy(() => loadSiteConfig());
        const result = yield* scaffoldSitesWorkflow({
          site: name,
          root,
          projectRoot: siteConfig?.root,
          frameworkId: args.framework,
          interactive,
          force: args.force,
          dir: siteConfig?.config.dir,
          build: siteConfig?.config.build,
        });

        const document = result && {
          site: name,
          path: result.path,
          framework: result.preset.id,
          packageManager: result.packageManager,
          directory: result.dir,
        };
        if (format === "json") return document;

        if (!result) {
          yield* output.log("Cancelled.");
          return document;
        }

        yield* output.success(
          `Wrote ${result.path} (${result.preset.label}, deploys ${result.dir}).`,
        );
        yield* output.log();
        yield* offerGitHubSecret({ apiKey: config.apiKey, root, interactive });
        yield* output.log();
        yield* output.dim("  Push to main on GitHub and the site goes live.");

        yield* offerLink;
        return document;
      }),
    json: (document) => document,
    errors: {},
  }),
  {
    flags: {
      site: siteOption,
      link: linkOption,
      framework: {
        ...flag.string(
          "framework",
          "Framework preset for the build steps (default: detected)",
        ),
        choices: FRAMEWORK_PRESETS.map((p) => p.id),
      },
      force: flag.boolean("force", "Overwrite an existing workflow file"),
    },
  },
);

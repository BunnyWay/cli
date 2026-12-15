import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Effect } from "effect";
import type { StorageZone } from "@/commands/storage/files-api.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { collectEnv } from "@/core/env.ts";
import { errorMessage, UserError } from "@/core/errors.ts";
import { formatBytes } from "@/core/format.ts";
import { normalizeHostname } from "@/core/hostnames/index.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import {
  deleteDeployFiles,
  fetchSystemHostname,
  promoteDeploy,
  rereadRemoteState,
  warnAfterPromote,
  writeRemoteState,
} from "./api.ts";
import {
  type RequestedBuild,
  resolveAutoBuild,
  resolveRequestedBuild,
  runBuildCommand,
} from "./build.ts";
import { detectFramework } from "./ci/frameworks.ts";
import { loadSiteConfig, saveSiteConfig } from "./config.ts";
import {
  AUTO_PRUNE_KEEP,
  type DeployRecord,
  type DeployRetention,
  deployIdError,
  findDeploy,
  markCurrent,
  type NotFoundMode,
  productionUrl,
  pruneVictims,
  type RemoteSiteState,
} from "./constants.ts";
import { type DeployIdentity, resolveDeployIdentity } from "./deploy-id.ts";
import { deleteBlocker } from "./deployments/delete.ts";
import {
  type PruneResult,
  PruneStateWriteError,
  pruneDeploys,
  resolveKeepCount,
} from "./deployments/prune.ts";
import { setupSiteDomain } from "./domains/index.ts";
import {
  linkOption,
  type SiteSelectorArgs,
  selectSite,
  siteOption,
} from "./interactive.ts";
import { createLinkedSite, promptSiteName } from "./provision.ts";
import {
  canPrompt,
  coreClientFor,
  refuse,
  sites,
  step,
  withProgress,
} from "./runtime.ts";
import { collectFiles, hashFiles, uploadDeploy } from "./uploader.ts";

interface DeployArgs extends SiteSelectorArgs {
  dir?: string;
  build?: string;
  env?: ReadonlyArray<string>;
  envFile?: string;
  force?: boolean;
  spa?: boolean;
  deployId?: string;
  keep?: number;
}

export function resolveNotFoundMode(
  paths: string[],
  opts: { configured?: boolean; detected?: boolean },
): NotFoundMode | undefined {
  const hasIndex = paths.includes("index.html");
  if (opts.configured) {
    if (!hasIndex) {
      throw new UserError(
        "`sites.spa` is enabled but the deploy directory has no index.html at its root.",
        "Client-side routing serves the root index.html for unknown paths; check `sites.dir` or the build output.",
      );
    }
    return "spa";
  }
  // A built 404.html is a deliberate not-found page, so it beats the framework heuristic; `sites.spa: true` still forces the fallback.
  const has404 = paths.includes("404.html");
  if (opts.configured === undefined && opts.detected && hasIndex && !has404)
    return "spa";
  return has404 ? "404" : undefined;
}

// Static generators emit an HTML file per page, so a lone root index.html with scripts is the client-routed signature.
export function looksLikeSpa(paths: string[]): boolean {
  const html = paths.filter((p) => /\.html?$/i.test(p));
  return (
    html.length === 1 &&
    html[0] === "index.html" &&
    paths.some((p) => /\.m?js$/i.test(p))
  );
}

interface DeployTarget {
  /** The ID this deploy will live under in storage. */
  deployId: string;
  /** True when these exact bytes are already uploaded under `deployId`. */
  skipUpload: boolean;
  /**
   * An existing deploy that blocks this one.
   *
   * `content`: the same ID already holds different bytes; the handler asks
   * before replacing them (--force answers yes).
   * `case`: an ID differing only in case exists. Never replaceable, because two
   * deploys whose paths differ only by case are indistinguishable to anything
   * that folds case, and the loser's files would back the winner's rollback.
   * `live`/`rollback`: the ID holds different bytes AND is the production
   * deploy or the rollback target. Never replaceable, because a replacement
   * empties and rewrites the very prefix being served (or rolled back to).
   */
  conflict?: {
    record: DeployRecord;
    reason: "content" | "case" | "live" | "rollback";
  };
}

/**
 * Decide which ID this deploy lands under and whether the upload can be skipped.
 *
 * Change detection keys on content, not the display ID, so a rebuilt `dist/` at
 * the same git sha is never wrongly skipped. An explicit ID is an assertion
 * about identity, so it never aliases onto an earlier deploy that merely shares
 * content: a catalog release keeps its own ID even when the bytes are identical
 * to the last one. Reusing an ID for different bytes rewrites what a rollback
 * to it would serve, so that is reported as a conflict rather than done quietly.
 */
export function resolveDeployTarget(opts: {
  deploys: DeployRecord[];
  identity: DeployIdentity;
  customId?: string;
  force: boolean;
  /** The production deploy and the rollback target; their content is never replaced in place. */
  current?: string;
  previous?: string;
}): DeployTarget {
  const { deploys, identity, customId, force, current, previous } = opts;

  const alreadyUploaded = force
    ? undefined
    : deploys.find((d) =>
        customId
          ? d.id === customId && d.contentHash === identity.contentHash
          : d.contentHash === identity.contentHash,
      );
  // A skipped deploy reuses the already-uploaded deploy's id; that's where its files live.
  const deployId = alreadyUploaded?.id ?? identity.id;
  const skipUpload = alreadyUploaded !== undefined;

  if (customId && !skipUpload) {
    const { caseVariant } = findDeploy(deploys, customId);
    if (caseVariant) {
      return {
        deployId,
        skipUpload,
        conflict: { record: caseVariant, reason: "case" },
      };
    }
  }

  if (!skipUpload) {
    const existing = deploys.find((d) => d.id === deployId);
    if (existing && existing.contentHash !== identity.contentHash) {
      // Replacing the deploy production serves (or would roll back to) rewrites the prefix the edge is pulling from, so it is refused outright, before the confirmable content conflict (which would otherwise send the caller down a dead end). A same-bytes re-upload stays fine: every write is byte-identical.
      if (deployId === current || deployId === previous) {
        return {
          deployId,
          skipUpload,
          conflict: {
            record: existing,
            reason: deployId === current ? "live" : "rollback",
          },
        };
      }
      if (customId) {
        return {
          deployId,
          skipUpload,
          conflict: { record: existing, reason: "content" },
        };
      }
    }
  }
  return { deployId, skipUpload };
}

const DOMAIN_HINT =
  "  Add a custom production domain: bunny sites domains add <domain>";

const DEPLOY_ID_HINT =
  "IDs become storage paths, so they take letters, digits, and -, _ or . (e.g. 20260827-1433-r42).";

// A CLI path arg is cwd-relative; `sites.dir` and the detected output dir are relative to the bunny.jsonc root, where the build runs.
export function resolveDeployDir(
  argDir: string | undefined,
  configDir: string | undefined,
  autoDir: string | undefined,
  root: string,
): string {
  if (argDir !== undefined) return resolve(argDir);
  return resolve(root, configDir ?? autoDir ?? ".");
}

interface DeployDocument {
  site: string;
  id: string;
  source?: DeployIdentity["source"];
  files?: number;
  bytes?: number;
  unchanged: boolean;
  live: boolean;
  production: string | null;
  keep: DeployRetention | null;
  pruned?: string[];
  pruneFailures?: PruneResult["failures"];
}

type DeployOutcome = DeployDocument | { cancelled: true };

const pruneFields = (
  keep: DeployRetention | undefined,
  pruneResult: PruneResult | undefined,
) =>
  typeof keep === "number"
    ? {
        pruned: pruneResult?.pruned ?? [],
        pruneFailures: pruneResult?.failures ?? [],
      }
    : {};

// Deploy a directory: hash, skip if unchanged, upload to `deploys/{id}/`, record state, then publish it as the live site. Deploys are immutable under their own id, so `sites deployments publish` rolls back to any of them without re-uploading. `--build` runs the build first with `--env`/`--env-file` overrides.
const sitesDeploy = sites.nativeFlow<DeployArgs>()({
  command: "deploy [dir]",
  describe: "Deploy a directory to a site.",
  examples: [
    ["$0 sites deploy ./dist", "Deploy a directory and publish it live"],
    ["$0 sites deploy --build", "Run the configured build, then deploy"],
    [
      '$0 sites deploy ./dist --build "npm run build"',
      "Explicit build command",
    ],
    ["$0 sites deploy ./dist --site my-site", "Target a specific site"],
    [
      "$0 sites deploy --build --env API_URL=https://api.example.com",
      "Override a build-time env var",
    ],
    [
      "$0 sites deploy --build --env-file .env.production",
      "Read build-time env overrides from a file",
    ],
    ["$0 sites deploy ./dist --spa", "Serve index.html for client-side routes"],
    [
      "$0 sites deploy ./catalog --deploy-id 20260827-1433-r42",
      "Identify the deploy with your own release ID",
    ],
    [
      "$0 sites deploy ./dist --keep 3",
      "Publish, then keep only the newest 3 deploys (this run only)",
    ],
  ],
  run: (args) =>
    Effect.gen(function* () {
      const { output: format, verbose } = args;
      const output = yield* Output;
      const interactive = yield* canPrompt(format);
      const flagKeep = yield* fromLegacy(() =>
        args.keep === undefined ? undefined : resolveKeepCount(args.keep),
      );
      const siteConfig = yield* fromLegacy(() => loadSiteConfig());
      const root = siteConfig?.root ?? process.cwd();
      const explicitDir = args.dir ?? siteConfig?.config.dir;

      if (args.build === undefined && (args.env?.length || args.envFile)) {
        return yield* refuse(
          "--env/--env-file only apply to builds.",
          "Add --build to run the build with these variables.",
        );
      }

      const build = args.build;
      const requestedBuild: RequestedBuild | undefined =
        build === undefined
          ? undefined
          : yield* fromLegacy(() =>
              resolveRequestedBuild(build, siteConfig?.config.build, root),
            );

      const { coreClient } = yield* coreClientFor(args);

      // No `force` here: deploy's --force only redeploys unchanged content, so the picker stays.
      const { site, offerLink } = yield* selectSite(coreClient, {
        site: args.site,
        link: args.link,
        output: format,
        offerCreate: Effect.gen(function* () {
          const name = yield* promptSiteName(undefined, true);
          return yield* createLinkedSite({ coreClient, name });
        }),
      });
      const { state, connection } = site;

      // The site's first-ever deploy is the one moment we offer a custom domain; declining self-limits, since the list is never empty again.
      const firstDeploy = state.deploys.length === 0;

      let etag = site.etag;

      // --keep applies to this run only; otherwise bunny.jsonc, then the site's recorded choice, decide what each deploy prunes.
      const keep: DeployRetention | undefined =
        flagKeep ?? siteConfig?.config.keep ?? state.keep;

      const preset = yield* fromLegacy(() => detectFramework(root));

      let autoDir: string | undefined;
      if (requestedBuild) {
        if (requestedBuild.label) {
          yield* output.info(`Detected ${requestedBuild.label}.`);
        }
        // No dir given: target the detected framework's output dir, not the repo root the build ran in.
        if (explicitDir === undefined) autoDir = requestedBuild.dir;
        yield* fromLegacy(async () => {
          const overrides = await collectEnv(
            args.env ? [...args.env] : undefined,
            args.envFile,
          );
          await runBuildCommand(requestedBuild.command, root, overrides);
        });
      } else if (interactive) {
        // No --build: offer to run the configured build, else a detected one.
        const configured = siteConfig?.config.build;
        const auto = configured
          ? { command: configured, label: "the configured build" }
          : yield* fromLegacy(() => resolveAutoBuild(root));
        if (auto) {
          // Target the framework's output dir unless one was given (whether or not the build runs).
          if (explicitDir === undefined && "dir" in auto) autoDir = auto.dir;
          const message = configured
            ? `Run ${auto.label} (\`${auto.command}\`) before deploying?`
            : `Detected ${auto.label}. Run \`${auto.command}\` before deploying?`;
          if (yield* (yield* Prompt).offer({ message, initial: true })) {
            yield* fromLegacy(() => runBuildCommand(auto.command, root, {}));
          }
        }
      }

      const dir = resolveDeployDir(
        args.dir,
        siteConfig?.config.dir,
        autoDir,
        root,
      );
      if (autoDir && explicitDir === undefined) {
        yield* output.info(`Deploying detected output directory: ${autoDir}`);
      }
      if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        return yield* refuse(`Directory not found: ${dir}`);
      }

      const files = yield* step("Hashing files...", () =>
        hashFiles(collectFiles(dir)),
      );
      if (files.length === 0) {
        return yield* refuse(
          `Nothing to deploy; ${dir} has no files.`,
          "Dotfiles and node_modules are excluded.",
        );
      }
      const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

      let configuredSpa = args.spa ?? siteConfig?.config.spa;
      const detectedPreset = configuredSpa === undefined ? preset : undefined;
      // Saved so it is asked once; an undetected toolchain would otherwise 404 on refresh.
      const paths = files.map((f) => f.path);
      if (
        configuredSpa === undefined &&
        !detectedPreset?.spa &&
        interactive &&
        looksLikeSpa(paths)
      ) {
        const spa = yield* (yield* Prompt).offer({
          message:
            "This looks like a single-page app. Serve index.html for client-side routes so deep links survive a refresh?",
          initial: true,
        });
        configuredSpa = spa;
        const savedTo = yield* fromLegacy(() => saveSiteConfig({ spa }));
        yield* output.dim(`  Saved sites.spa: ${spa} to ${savedTo}`);
      }
      const notFound = yield* fromLegacy(() =>
        resolveNotFoundMode(paths, {
          configured: configuredSpa,
          detected: detectedPreset?.spa,
        }),
      );
      const notFoundNote =
        notFound === "spa"
          ? `Client-side routing: unknown paths serve index.html${detectedPreset ? ` (detected ${detectedPreset.label}; set sites.spa in bunny.jsonc to override)` : ""}.`
          : notFound === "404"
            ? "Not-found page: 404.html."
            : undefined;

      const customId = args.deployId?.trim();
      // An explicitly supplied empty ID (e.g. --deploy-id "$UNSET_VAR" in CI) must error, not silently fall back to the derived ID.
      if (customId !== undefined) {
        const problem = deployIdError(customId);
        if (problem) {
          return yield* refuse(
            `Deploy ID "${customId}" ${problem}.`,
            DEPLOY_ID_HINT,
          );
        }
      }

      const identity = yield* fromLegacy(() =>
        resolveDeployIdentity(dir, files, customId),
      );
      const target = resolveDeployTarget({
        deploys: state.deploys,
        identity,
        customId,
        force: args.force ?? false,
        current: state.current,
        previous: state.previous,
      });

      if (
        target.conflict?.reason === "live" ||
        target.conflict?.reason === "rollback"
      ) {
        const role =
          target.conflict.reason === "live"
            ? "the live production deploy"
            : "the rollback target";
        return yield* refuse(
          `Deploy ${target.deployId} is ${role} for ${state.name}, and this content differs from what it holds.`,
          "Replacing it in place would rewrite files while they are being served. Deploy under a new --deploy-id, or publish another deploy first and re-run.",
        );
      }
      if (target.conflict?.reason === "case") {
        return yield* refuse(
          `Deploy ${target.conflict.record.id} already exists for ${state.name}, differing from "${customId}" only in case.`,
          `Reuse that exact ID to redeploy it, or pick one that isn't a case variant.`,
        );
      }
      if (target.conflict?.reason === "content") {
        // Rolling back to the ID would serve the new files instead of the originals, so replacing is opt-in.
        yield* requireConfirmable(args, {
          message: `Deploy ${customId} already exists for ${state.name} with different content; replacing it needs a confirmation prompt.`,
          hint: "Pick another ID, or re-run with --force to replace it non-interactively.",
        });
        const proceed = yield* gateUnlessForced(
          args.force,
          `Deploy ${customId} already exists for ${state.name} with different content. Replace it?`,
        );
        if (!proceed) {
          yield* output.log("Cancelled.");
          return { cancelled: true } as DeployOutcome;
        }
      }

      const { deployId, skipUpload } = target;
      const alreadyLive = state.current === deployId;

      // The mode comes from config, not content, so it must still land when the bytes alias onto an existing record.
      const aliased = skipUpload
        ? state.deploys.find((d) => d.id === deployId)
        : undefined;
      if (aliased && aliased.notFound !== notFound) {
        aliased.notFound = notFound;
        const written = etag;
        etag = yield* fromLegacy(() =>
          writeRemoteState(connection, state, written),
        );
      }

      // The production URL prefers the custom domain; only fetch the system host when there is none.
      const systemHost = state.domain
        ? undefined
        : yield* fromLegacy(() =>
            fetchSystemHostname(coreClient, state.pullZoneId),
          );
      const production = productionUrl(state, systemHost);

      if (skipUpload && alreadyLive) {
        const promoted = yield* step("Checking routing...", () =>
          promoteDeploy({ coreClient, state, deployId }),
        );
        warnAfterPromote(promoted, deployId);

        const pruneResult = yield* pruneWithKeep(connection, state, keep);

        const document: DeployDocument = {
          site: state.name,
          id: deployId,
          unchanged: true,
          live: promoted.confirmed,
          production: production ?? null,
          keep: keep ?? null,
          ...pruneFields(keep, pruneResult),
        };
        if (format === "json") return document as DeployOutcome;

        yield* output.info(
          `No changes: deploy ${deployId} is already live. Use --force to redeploy.`,
        );
        if (production) yield* output.log(`  ${production}`);

        etag = yield* reportOrAskPrune(pruneResult, keep, {
          state,
          connection,
          etag,
          interactive,
        });

        // The common repeat path after declining the first-deploy domain offer still gets the hint.
        if (!state.domain) yield* output.dim(DOMAIN_HINT);
        return document as DeployOutcome;
      }

      if (!skipUpload) {
        // Unless these exact bytes are already recorded under the ID, the upload starts from an empty prefix: emptying first is what keeps a replaced deploy free of files the new content dropped, and also clears half-written leftovers from an interrupted earlier run.
        const existing = state.deploys.find((d) => d.id === deployId);
        if (existing && existing.contentHash !== identity.contentHash) {
          // Revalidate on fresh state right before anything destructive: the confirmation window is long enough for a concurrent publish to have made this ID live.
          const fresh = yield* fromLegacy(() =>
            rereadRemoteState(
              connection,
              "Retry the deploy; nothing was replaced.",
            ),
          );
          const blocker = deleteBlocker(fresh.state, deployId);
          if (blocker) {
            return yield* refuse(
              `Deploy ${deployId} became ${blocker} for ${state.name} while this deploy was being prepared.`,
              "Publish another deploy first and re-run, or deploy under a new --deploy-id.",
            );
          }
          // Drop the record before deleting its files, so no record ever vouches for a prefix mid-rewrite (a concurrent publish re-reads state and refuses an ID without one), and a crashed replacement re-runs as a fresh upload.
          state.deploys = state.deploys.filter((d) => d.id !== deployId);
          const written = etag;
          etag = yield* fromLegacy(() =>
            writeRemoteState(connection, state, written, {
              removedIds: [deployId],
            }),
          );
        }
        if (existing?.contentHash !== identity.contentHash) {
          yield* fromLegacy(() => deleteDeployFiles(connection, deployId));
        }

        yield* withProgress(`Uploading ${files.length} files...`, (relabel) =>
          uploadDeploy(connection, deployId, files, {
            onFileUploaded: (done, total) => {
              relabel(
                `Uploading ${done}/${total} files (${formatBytes(totalBytes)} total)...`,
              );
            },
          }),
        );

        // Record the deploy. A re-deployed ID keeps its slot but gets fresh metadata; the purge on promote drops the old bytes from cache.
        const record: DeployRecord = {
          id: deployId,
          createdAt: new Date().toISOString(),
          notFound,
          source: identity.source,
          gitSha: identity.gitSha,
          dirty: identity.dirty,
          contentHash: identity.contentHash,
          files: files.length,
          bytes: totalBytes,
        };
        state.deploys = [
          record,
          ...state.deploys.filter((d) => d.id !== deployId),
        ];
        const written = etag;
        etag = yield* fromLegacy(() =>
          writeRemoteState(connection, state, written),
        );
      }

      const promoted = yield* step("Publishing to production...", async () => {
        const result = await promoteDeploy({ coreClient, state, deployId });
        markCurrent(state, deployId);
        etag = await writeRemoteState(connection, state, etag, {
          promotedTo: deployId,
        });
        return result;
      });
      warnAfterPromote(promoted, deployId);

      const pruneResult = yield* pruneWithKeep(connection, state, keep);

      const document: DeployDocument = {
        site: state.name,
        id: deployId,
        source: identity.source,
        files: files.length,
        bytes: totalBytes,
        unchanged: skipUpload,
        live: promoted.confirmed,
        production: production ?? null,
        keep: keep ?? null,
        ...pruneFields(keep, pruneResult),
      };
      if (format === "json") return document as DeployOutcome;

      if (skipUpload) {
        yield* output.success(
          promoted.confirmed
            ? `Deploy ${deployId} is now live.`
            : `Published deploy ${deployId}.`,
        );
      } else {
        yield* output.success(
          `Deployed ${deployId} (${files.length} files, ${formatBytes(totalBytes)}).`,
        );
      }
      if (production) yield* output.info(`Production: ${production}`);
      if (notFoundNote) yield* output.info(notFoundNote);

      etag = yield* reportOrAskPrune(pruneResult, keep, {
        state,
        connection,
        etag,
        interactive,
      });

      // Domainless sites: the first deploy offers a custom production domain, later ones just hint.
      if (!state.domain) {
        yield* output.log();
        let handled = false;
        if (firstDeploy && interactive) {
          const value = yield* Effect.orElseSucceed(
            (yield* Prompt).text({
              message:
                "Custom domain for this site's production URL (leave blank to skip):",
            }),
            () => "",
          );
          const domain = normalizeHostname(value) || undefined;
          if (domain) {
            handled = true;
            // The domain flow writes state, so it needs the etag from this deploy's writes, not the stale read.
            site.etag = etag;
            const failed = yield* Effect.promise(() =>
              setupSiteDomain({
                coreClient,
                site,
                domain,
                interactive: true,
                verbose,
              }).then(
                () => undefined,
                (err: unknown) => errorMessage(err),
              ),
            );
            if (failed !== undefined) {
              yield* output.warn(
                `Couldn't finish setting up ${domain}: ${failed}`,
              );
              yield* output.dim(
                `  Retry later: bunny sites domains add ${domain} ${state.name}`,
              );
            }
          }
        }
        if (!handled) yield* output.dim(DOMAIN_HINT);
      }

      yield* offerLink;
      return document as DeployOutcome;
    }),
  json: (result) => ("cancelled" in result ? undefined : result),
  errors: {},
});

const deployLeaf = toLeaf(sitesDeploy, {
  positionals: {
    dir: positional.string(
      "dir",
      "Directory to deploy (defaults to `sites.dir` in bunny.jsonc, then the detected framework's output dir when building, then the current directory)",
    ),
  },
  flags: {
    site: siteOption,
    link: linkOption,
    build: flag.string(
      "build",
      "Run a build first. Pass a command, or use the bare flag to run `sites.build` from bunny.jsonc (else the detected framework's build)",
    ),
    env: list.flag("env", "Build-time env override (KEY=VALUE, repeatable)"),
    envFile: flag.string(
      "env-file",
      "Read build-time env overrides from a dotenv-style file",
    ),
    force: flag.boolean(
      "force",
      "Deploy even when the content is unchanged, and replace an existing --deploy-id's content without asking",
    ),
    deployId: flag.string(
      "deploy-id",
      "Identify this deploy yourself (e.g. a release or catalog ID) instead of using the git sha or content hash; used exactly as given",
    ),
    keep: flag.number(
      "keep",
      "After publishing, keep only the newest N deploys for this run (live and previous are always kept); overrides sites.keep",
    ),
    spa: flag.boolean(
      "spa",
      "Serve index.html for client-side routes (--no-spa serves the 404 page instead); overrides sites.spa and framework detection, and skips the prompt",
    ),
  },
});

/** The words of a deploy command line with `--env` taken out whole (a value may hold commas) and a bare `--build` given an empty value. */
export function deployWords(args: ReadonlyArray<string>): {
  words: string[];
  env: string[];
} {
  const words: string[] = [];
  const env: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i] ?? "";
    if (word === "--") {
      words.push(...args.slice(i));
      break;
    }
    if (word.startsWith("--env=")) {
      env.push(word.slice("--env=".length));
      continue;
    }
    if (word === "--env") {
      const value = args[i + 1];
      if (value !== undefined) {
        env.push(value);
        i++;
        continue;
      }
    }
    if (word === "--build") {
      const next = args[i + 1];
      if (next === undefined || (next.startsWith("-") && next !== "-")) {
        words.push("--build=");
        continue;
      }
    }
    words.push(word);
  }
  return { words, env };
}

/** `bunny sites deploy`: the bare `--build` and comma-safe `--env` are read here, the rest by the leaf's own parser. */
export const sitesDeployLeaf: NativeLeaf = {
  ...deployLeaf,
  run: (path, args, globals) => {
    const { words, env } = deployWords(args);
    // Globals are spread under the parsed values, so `env` reaches the handler when the parser saw no `--env` itself.
    const withEnv = (
      env.length > 0 ? { ...globals, env } : globals
    ) as GlobalArgs;
    return deployLeaf.run(path, words, withEnv);
  },
};

const pruneWithKeep = (
  connection: StorageZone,
  state: RemoteSiteState,
  keep: DeployRetention | undefined,
) => {
  if (typeof keep !== "number") return Effect.succeed(undefined);
  const victims = pruneVictims(
    state.deploys,
    keep,
    state.current,
    state.previous,
  );
  if (victims.length === 0) return Effect.succeed(undefined);
  return safePrune(connection, victims, keep);
};

// Returns the state etag, which moves when the site records its retention choice.
const reportOrAskPrune = (
  pruneResult: PruneResult | undefined,
  keep: DeployRetention | undefined,
  opts: {
    state: RemoteSiteState;
    connection: StorageZone;
    etag: string;
    interactive: boolean;
  },
) =>
  Effect.gen(function* () {
    if (pruneResult) yield* reportPrune(pruneResult);
    if (keep === undefined) return yield* askAutoPrune(opts);
    yield* warnStorage(opts.state, keep, pruneResult?.pruned ?? []);
    return opts.etag;
  });

// Every deploy, pruned or not, says that deploys are full copies billed as storage.
const warnStorage = (
  state: RemoteSiteState,
  keep: DeployRetention | undefined,
  pruned: string[],
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const stored = state.deploys.filter((d) => !pruned.includes(d.id));
    const bytes = stored.reduce((sum, d) => sum + d.bytes, 0);
    const summary = `Each deploy uploads to a new folder in storage you're billed for; ${stored.length} stored for ${state.name} (${formatBytes(bytes)}).`;
    if (typeof keep === "number") {
      const kept =
        keep === AUTO_PRUNE_KEEP
          ? "the live and previous deploys"
          : `the newest ${keep} (plus live and previous)`;
      yield* output.dim(
        `${summary} Older ones are pruned after each deploy, keeping ${kept}.`,
      );
      return;
    }
    yield* output.log();
    yield* output.warn(
      keep === "all"
        ? `${summary} sites.keep is "all", so nothing is pruned and storage grows with every deploy.`
        : `${summary} Nothing is pruned yet, so storage grows with every deploy.`,
    );
  });

const safePrune = (
  connection: StorageZone,
  victims: DeployRecord[],
  keep: number,
) =>
  withProgress(
    "Pruning old deploys...",
    async (relabel): Promise<PruneResult> => {
      try {
        return await pruneDeploys(connection, victims, keep, relabel);
      } catch (err) {
        if (err instanceof PruneStateWriteError) throw err;
        return {
          pruned: [],
          kept: [],
          failures: victims.map((v) => ({
            id: v.id,
            error: errorMessage(err),
          })),
        };
      }
    },
  );

const reportPrune = ({ pruned, failures }: PruneResult) =>
  Effect.gen(function* () {
    const output = yield* Output;
    if (pruned.length > 0) {
      yield* output.info(
        `Pruned ${pruned.length} old deploy(s): ${pruned.join(", ")}.`,
      );
    }
    for (const failure of failures) {
      yield* output.warn(`Couldn't prune ${failure.id}: ${failure.error}`);
    }
  });

// Sites from before auto-prune choose once: an interactive deploy asks and records the answer; anything else prunes nothing and says how to choose.
const askAutoPrune = (opts: {
  state: RemoteSiteState;
  connection: StorageZone;
  etag: string;
  interactive: boolean;
}) =>
  Effect.gen(function* () {
    const { state, connection } = opts;
    const output = yield* Output;
    yield* warnStorage(state, undefined, []);
    const victims = pruneVictims(
      state.deploys,
      AUTO_PRUNE_KEEP,
      state.current,
      state.previous,
    );

    if (!opts.interactive) {
      yield* output.dim(
        `  Deploys now prune automatically to the live and previous ones, but ${state.name} needs to opt in first: run bunny sites deploy in a terminal once, or set sites.keep in bunny.jsonc (0 keeps live and previous, "all" keeps everything).`,
      );
      return opts.etag;
    }

    const bytes = victims.reduce((sum, d) => sum + d.bytes, 0);
    const proceed = yield* (yield* Prompt).offer({
      message:
        victims.length === 0
          ? `Deploys now prune automatically, keeping only the live and previous ones. Turn this on for ${state.name}?`
          : `Deploys now prune automatically, keeping only the live and previous ones. Delete ${victims.length} older deploy(s) (${formatBytes(bytes)}) now and after every deploy?`,
    });

    state.keep = proceed ? AUTO_PRUNE_KEEP : "all";
    const etag = yield* fromLegacy(() =>
      writeRemoteState(connection, state, opts.etag),
    );

    if (!proceed) {
      yield* output.dim(
        `  Keeping every deploy for ${state.name}. Set sites.keep in bunny.jsonc to change this, or prune by hand with bunny sites deployments prune.`,
      );
      return etag;
    }

    if (victims.length > 0) {
      yield* reportPrune(
        yield* safePrune(connection, victims, AUTO_PRUNE_KEEP),
      );
    }
    return etag;
  });

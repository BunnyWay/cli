import {
  EnvFile,
  ProcessRunner,
  Progress,
  ProjectConfig,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import type { HttpClient } from "@effect/platform";
import { Layer, Option } from "effect";
import type { GlobalArgs } from "@/core/types.ts";
import { type Account, liveAccountLayer } from "./account.ts";
import type { Browser } from "./browser.ts";
import { type ApiCredential, apiCredentialLayer } from "./credential.ts";
import { liveEnvFile } from "./host/env-file.ts";
import { liveProcessRunner } from "./host/process-runner.ts";
import { liveProgress } from "./host/progress.ts";
import { liveProjectConfig } from "./host/project-config.ts";
import { liveProjectDirectory } from "./host/project-directory.ts";
import { httpLayer } from "./http.ts";
import type { Interactivity } from "./interactivity.ts";
import { terminalLayer } from "./live.ts";
import type { Output } from "./output.ts";
import type { Prompt } from "./prompt.ts";

/**
 * The kit's host services, as this CLI provides them, with `ProjectConfig`
 * bound to `projectConfig` when it is some: an absolute path of any name,
 * which a family resolves once from its flag. `ProjectDirectory` is never
 * bound.
 */
export const hostLayerFor = (
  projectConfig: Option.Option<string>,
): Layer.Layer<
  ProjectDirectory | ProjectConfig | ProcessRunner | Progress | EnvFile
> =>
  Layer.mergeAll(
    Layer.succeed(ProjectDirectory, liveProjectDirectory()),
    Layer.succeed(ProcessRunner, liveProcessRunner),
    Layer.succeed(Progress, liveProgress),
    Layer.succeed(EnvFile, liveEnvFile()),
    Layer.succeed(
      ProjectConfig,
      liveProjectConfig({}, Option.getOrUndefined(projectConfig)),
    ),
  );

/** The kit's host services, as this CLI provides them, unbound. */
export const hostLayer: Layer.Layer<
  ProjectDirectory | ProjectConfig | ProcessRunner | Progress | EnvFile
> = hostLayerFor(Option.none());

/** Everything the CLI's edge provides to any command family. */
export type EdgeServices =
  | Prompt
  | Output
  | Browser
  | Interactivity
  | ProjectDirectory
  | ProjectConfig
  | ProcessRunner
  | Progress
  | EnvFile
  | ApiCredential
  | HttpClient.HttpClient
  | Account;

/**
 * The edge for one invocation. A family builds its own layer on top of it:
 * its clients and adapters, provided with this, and merged with it.
 *
 * The credential and the transport are each one layer value, given to the
 * commands and to `Account` alike: a layer is built once per value, so the
 * configuration is resolved once however many of them ask, and `GET /user`
 * goes through the transport every other call goes through.
 */
export const edgeLayer = (
  args: GlobalArgs,
  options: {
    /** Property names the family keeps out of its `--verbose` bodies besides the secret-named ones. */
    readonly withhold?: ReadonlyArray<string>;
    /** The configuration file the run was given, an absolute path of any name: `ProjectConfig` is then bound to it. None, or left out, is today's edge. */
    readonly projectConfig?: Option.Option<string>;
  } = {},
): Layer.Layer<EdgeServices> => {
  const credential = apiCredentialLayer(args);
  const http = httpLayer(args, options.withhold);
  return Layer.mergeAll(
    terminalLayer,
    // Unbound, the very `hostLayer` value: the edge's unbound form and `hostLayer`'s other users share one layer, as before the flag.
    options.projectConfig === undefined || Option.isNone(options.projectConfig)
      ? hostLayer
      : hostLayerFor(options.projectConfig),
    credential,
    http,
    Layer.provide(liveAccountLayer, Layer.merge(credential, http)),
  );
};

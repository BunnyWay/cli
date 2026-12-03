import { ProcessRunner } from "@bunny.net/effect-kit";
import {
  type ApiAccess,
  apiClient,
  type CredentialFailure,
} from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Context, Effect, Layer } from "effect";
import { httpEnvironmentRepository } from "./environment/adapters/http-environment-repository.ts";
import { EnvironmentRepository } from "./environment/ports/environment-repository.ts";
import { fsProjectFiles } from "./project/adapters/fs-project-files.ts";
import { gitTemplateSource } from "./project/adapters/git-template-source.ts";
import { probingPackageManagers } from "./project/adapters/probing-package-managers.ts";
import { PackageManagers } from "./project/ports/package-managers.ts";
import { ProjectFiles } from "./project/ports/project-files.ts";
import { TemplateSource } from "./project/ports/template-source.ts";
import { httpReleaseRepository } from "./release/adapters/http-release-repository.ts";
import { ReleaseRepository } from "./release/ports/release-repository.ts";
import { ComputeApi } from "./script/adapters/compute-api.ts";
import { httpScriptCode } from "./script/adapters/http-script-code.ts";
import { httpScriptRepository } from "./script/adapters/http-script-repository.ts";
import { ScriptCode } from "./script/ports/script-code.ts";
import { ScriptRepository } from "./script/ports/script-repository.ts";
import { httpStatisticsRepository } from "./statistics/adapters/http-statistics-repository.ts";
import { StatisticsRepository } from "./statistics/ports/statistics-repository.ts";

/** The ports of this package that reach the account. */
export type ScriptingServices =
  | ScriptRepository
  | EnvironmentRepository
  | StatisticsRepository
  | ReleaseRepository
  | ScriptCode;

/**
 * The package's ports over the bunny.net API. `access` is the account's
 * credential and host; it is not asked for until a port is first used, so
 * a command that reads nothing needs no login.
 */
export const scriptingLayer = <R>(
  access: Effect.Effect<ApiAccess, CredentialFailure, R>,
): Layer.Layer<ScriptingServices, never, R | HttpClient.HttpClient> =>
  Layer.effectContext(
    Effect.map(apiClient(ComputeApi, access), (compute) =>
      Context.make(ScriptRepository, httpScriptRepository(compute)).pipe(
        Context.add(EnvironmentRepository, httpEnvironmentRepository(compute)),
        Context.add(StatisticsRepository, httpStatisticsRepository(compute)),
        Context.add(ReleaseRepository, httpReleaseRepository(compute)),
        Context.add(ScriptCode, httpScriptCode(compute)),
      ),
    ),
  );

/** The ports of this package that reach the machine and not the account: what making a project needs. */
export type ProjectServices = TemplateSource | ProjectFiles | PackageManagers;

/**
 * The project ports on this machine: `git`, the file system, and the
 * package managers found by running them. `userAgent` is the caller's
 * `npm_config_user_agent`, which names the manager that started the CLI.
 * Every process goes through the host's `ProcessRunner`.
 */
export const projectLayer = (
  userAgent: string | undefined,
): Layer.Layer<ProjectServices, never, ProcessRunner> =>
  Layer.effectContext(
    Effect.map(ProcessRunner, (runner) =>
      Context.make(TemplateSource, gitTemplateSource(runner)).pipe(
        Context.add(ProjectFiles, fsProjectFiles),
        Context.add(PackageManagers, probingPackageManagers(runner, userAgent)),
      ),
    ),
  );

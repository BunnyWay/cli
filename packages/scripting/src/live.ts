import {
  type ApiAccess,
  apiClient,
  type CredentialFailure,
} from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Context, Effect, Layer } from "effect";
import { httpEnvironmentRepository } from "./environment/adapters/http-environment-repository.ts";
import { EnvironmentRepository } from "./environment/ports/environment-repository.ts";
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

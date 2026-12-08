import { Context, Layer } from "effect";
import { EnvironmentRepository } from "../../environment/ports/environment-repository.ts";
import type { ScriptingServices } from "../../live.ts";
import { ReleaseRepository } from "../../release/ports/release-repository.ts";
import { ScriptCode } from "../../script/ports/script-code.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { StatisticsRepository } from "../../statistics/ports/statistics-repository.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";
import { memoryEnvironmentRepository } from "./environment-repository.ts";
import { memoryReleaseRepository } from "./release-repository.ts";
import { memoryScriptCode } from "./script-code.ts";
import { memoryScriptRepository } from "./script-repository.ts";
import { memoryStatisticsRepository } from "./statistics-repository.ts";

/** The package's ports over an account held in memory, for a use-case test. */
export const memoryScripting = (
  source: MemoryAccount | MemoryStore,
): Layer.Layer<ScriptingServices> => {
  // One store for every port, so a write through one is read through another.
  const account = storeOf(source);
  return Layer.succeedContext(
    Context.make(ScriptRepository, memoryScriptRepository(account)).pipe(
      Context.add(EnvironmentRepository, memoryEnvironmentRepository(account)),
      Context.add(StatisticsRepository, memoryStatisticsRepository(account)),
      Context.add(ReleaseRepository, memoryReleaseRepository(account)),
      Context.add(ScriptCode, memoryScriptCode(account)),
    ),
  );
};

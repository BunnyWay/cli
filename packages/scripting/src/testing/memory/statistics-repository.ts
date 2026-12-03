import { Effect, Option } from "effect";
import { ScriptNotFound } from "../../script/domain/script.ts";
import type { StatisticsReport } from "../../statistics/domain/statistics.ts";
import type { StatisticsRepositoryService } from "../../statistics/ports/statistics-repository.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

const NOTHING: StatisticsReport = {
  totalRequests: 0,
  totalCpuTimeMs: 0,
  averageCpuTimeMs: 0,
  totalMonthlyCost: 0,
  buckets: [],
};

/** `StatisticsRepository` over an account held in memory. It holds one report per grouping and no history, so a window changes nothing. */
export const memoryStatisticsRepository = (
  source: MemoryAccount | MemoryStore,
): StatisticsRepositoryService => ({
  query: (script, query) =>
    Effect.suspend(() => {
      const { account } = storeOf(source);
      if (!account.scripts.some((held) => held.id === script)) {
        return Effect.fail(new ScriptNotFound({ id: script }));
      }
      const held = account.statistics.get(script);
      if (held === undefined) return Effect.succeed(NOTHING);
      return Effect.succeed(
        Option.contains(query.grouping, "hour") ? held.byHour : held.byDay,
      );
    }),
});

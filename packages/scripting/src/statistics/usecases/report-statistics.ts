import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import type {
  StatisticsQuery,
  StatisticsReport,
} from "../domain/statistics.ts";
import { StatisticsRepository } from "../ports/statistics-repository.ts";

/** What a script served and used over the window asked for. */
export const reportStatistics = (
  script: ScriptId,
  query: StatisticsQuery,
): Effect.Effect<
  StatisticsReport,
  ScriptNotFound | RemoteFailure,
  StatisticsRepository
> =>
  Effect.flatMap(StatisticsRepository, (statistics) =>
    statistics.query(script, query),
  );

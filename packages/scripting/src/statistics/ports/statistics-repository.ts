import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import type {
  StatisticsQuery,
  StatisticsReport,
} from "../domain/statistics.ts";

export interface StatisticsRepositoryService {
  /** What one script served and used, over the window and in the grouping asked for. */
  readonly query: (
    script: ScriptId,
    query: StatisticsQuery,
  ) => Effect.Effect<StatisticsReport, ScriptNotFound | RemoteFailure>;
}

/** The usage statistics the account keeps for its scripts. */
export class StatisticsRepository extends Context.Tag(
  "@bunny.net/scripting/StatisticsRepository",
)<StatisticsRepository, StatisticsRepositoryService>() {}

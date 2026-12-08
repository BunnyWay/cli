import {
  type CredentialFailure,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Option, Schema } from "effect";
import { type Compute, OPERATIONS } from "../../script/adapters/compute-api.ts";
import { missingScript } from "../../script/adapters/wire.ts";
import type { Bucket, StatisticsReport } from "../domain/statistics.ts";
import type { StatisticsRepositoryService } from "../ports/statistics-repository.ts";

const Chart = Schema.optional(
  Schema.NullOr(Schema.Record({ key: Schema.String, value: Schema.Number })),
);

/** What a report cannot do without: the spec marks every field optional, and a report with no totals is not one. */
const WireStatistics = Schema.Struct({
  TotalRequestsServed: Schema.Number,
  TotalCpuUsed: Schema.Number,
  TotalMonthlyCost: Schema.Number,
  AverageCpuTimePerExecution: Schema.Number,
  RequestsServedChart: Chart,
  AverageCpuTimeChart: Chart,
  TotalCpuTimeChart: Chart,
});

/** The API's three charts, each keyed by time, as one axis: a step any chart names is a bucket. */
const bucketsOf = (wire: typeof WireStatistics.Type): ReadonlyArray<Bucket> => {
  const requests = wire.RequestsServedChart ?? {};
  const average = wire.AverageCpuTimeChart ?? {};
  const total = wire.TotalCpuTimeChart ?? {};
  const at = (chart: Readonly<Record<string, number>>, time: string) =>
    Object.hasOwn(chart, time)
      ? Option.fromNullable(chart[time])
      : Option.none();
  return [
    ...new Set([
      ...Object.keys(requests),
      ...Object.keys(average),
      ...Object.keys(total),
    ]),
  ]
    .sort()
    .map((time) => ({
      time,
      requests: at(requests, time),
      averageCpuTimeMs: at(average, time),
      totalCpuTimeMs: at(total, time),
    }));
};

const reportOf = (wire: typeof WireStatistics.Type): StatisticsReport => ({
  totalRequests: wire.TotalRequestsServed,
  totalCpuTimeMs: wire.TotalCpuUsed,
  averageCpuTimeMs: wire.AverageCpuTimePerExecution,
  totalMonthlyCost: wire.TotalMonthlyCost,
  buckets: bucketsOf(wire),
});

/** `StatisticsRepository` over the Compute API. Nothing is sent that was not asked for: the server owns the defaults. */
export const httpStatisticsRepository = (
  compute: Compute<CredentialFailure>,
): StatisticsRepositoryService => ({
  query: (script, query) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const answer = yield* withApiFailures(
        api.statistics({
          path: { id: script },
          query: {
            ...Option.match(query.from, {
              onNone: () => ({}),
              onSome: (dateFrom) => ({ dateFrom }),
            }),
            ...Option.match(query.to, {
              onNone: () => ({}),
              onSome: (dateTo) => ({ dateTo }),
            }),
            ...Option.match(query.grouping, {
              onNone: () => ({}),
              onSome: (grouping) => ({ hourly: grouping === "hour" }),
            }),
          },
        }),
      );
      const report = yield* readAnswer(
        WireStatistics,
        OPERATIONS.statistics,
        answer.status,
      )(answer.value);
      return reportOf(report);
    }).pipe(missingScript(script)),
});

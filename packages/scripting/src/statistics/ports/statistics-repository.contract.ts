import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import type {
  StatisticsQuery,
  StatisticsReport,
} from "../domain/statistics.ts";
import type { StatisticsRepositoryService } from "./statistics-repository.ts";

/** What a `StatisticsRepository` contract case is handed. */
export interface StatisticsRepositorySubject {
  readonly repository: StatisticsRepositoryService;
  /** A script with traffic, and its reports over the server's own window, by day and by hour. */
  readonly busy: {
    readonly script: ScriptId;
    readonly byDay: StatisticsReport;
    readonly byHour: StatisticsReport;
  };
  /** A script that exists and served nothing. */
  readonly idle: ScriptId;
  /** An id no script has. */
  readonly missing: ScriptId;
}

const ANYTHING: StatisticsQuery = {
  from: Option.none(),
  to: Option.none(),
  grouping: Option.none(),
};

export const statisticsRepositoryContract =
  defineContract<StatisticsRepositorySubject>("StatisticsRepository", {
    "with nothing asked for, the report is the server's own window, by day": (
      s,
    ) =>
      Effect.gen(function* () {
        expect(s.busy.byDay).not.toEqual(s.busy.byHour);
        expect(yield* s.repository.query(s.busy.script, ANYTHING)).toEqual(
          s.busy.byDay,
        );
        expect(
          yield* s.repository.query(s.busy.script, {
            ...ANYTHING,
            grouping: Option.some("day"),
          }),
        ).toEqual(s.busy.byDay);
      }),
    "grouped by hour, the report is the hourly one": (s) =>
      Effect.gen(function* () {
        expect(
          yield* s.repository.query(s.busy.script, {
            ...ANYTHING,
            grouping: Option.some("hour"),
          }),
        ).toEqual(s.busy.byHour);
      }),
    "buckets are in order of time, and a chart with no value for a step leaves it empty":
      (s) =>
        Effect.gen(function* () {
          const { buckets } = yield* s.repository.query(
            s.busy.script,
            ANYTHING,
          );
          const times = buckets.map((bucket) => bucket.time);
          expect(times.length).toBeGreaterThan(2);
          expect(times).toEqual([...times].sort());
          // The subject's report must have gaps, or this holds of an adapter that fills them with zeroes.
          expect(buckets.some((bucket) => Option.isNone(bucket.requests))).toBe(
            true,
          );
          expect(
            buckets.some((bucket) => Option.isNone(bucket.averageCpuTimeMs)),
          ).toBe(true);
          expect(
            buckets.some((bucket) => Option.contains(bucket.requests, 0)),
          ).toBe(true);
        }),
    "a script that served nothing has totals of zero, and no bucket of its report counts anything":
      (s) =>
        Effect.gen(function* () {
          // The API sends such a script a bucket of zeroes for each step of the window; a subject may hold none.
          const { buckets, ...totals } = yield* s.repository.query(
            s.idle,
            ANYTHING,
          );
          expect(totals).toEqual({
            totalRequests: 0,
            totalCpuTimeMs: 0,
            averageCpuTimeMs: 0,
            totalMonthlyCost: 0,
          });
          expect(
            buckets.filter(
              (bucket) =>
                !Option.contains(bucket.requests, 0) ||
                !Option.contains(bucket.totalCpuTimeMs, 0) ||
                Option.isSome(bucket.averageCpuTimeMs),
            ),
          ).toEqual([]);
        }),
    "a window, with either end alone or both, is taken and answered": (s) =>
      Effect.gen(function* () {
        const from = Option.some(new Date("2026-03-01T00:00:00.000Z"));
        const to = Option.some(new Date("2026-03-05T00:00:00.000Z"));
        for (const query of [
          { ...ANYTHING, from },
          { ...ANYTHING, to },
          { ...ANYTHING, from, to },
        ]) {
          // Neither subject keeps a history, so a window is taken and changes nothing: what it sends is the adapter's own test.
          expect(yield* s.repository.query(s.busy.script, query)).toEqual(
            s.busy.byDay,
          );
        }
      }),
    "query fails with ScriptNotFound when no script has the id": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          s.repository.query(s.missing, ANYTHING),
        );
        expect(failure._tag).toBe("ScriptNotFound");
        expect(failure).toMatchObject({ id: s.missing });
      }),
  });

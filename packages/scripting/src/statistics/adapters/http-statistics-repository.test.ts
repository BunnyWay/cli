import { describe, expect } from "bun:test";
import { describeKnownCause } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Option } from "effect";
import { SEEDED } from "../../testing/account.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import type { Grouping, StatisticsQuery } from "../domain/statistics.ts";
import { StatisticsRepository } from "../ports/statistics-repository.ts";

/** What the HTTP adapter does that the contract cannot state: the query it sends for each thing asked, and what it needs of an answer. */

const STATISTICS = `/compute/script/${SEEDED.alpha}/statistics`;
const OPERATION = "edgeScriptStatisticsEndpointGetEdgeScriptStatisticsEndpoint";

const nothing: StatisticsQuery = {
  from: Option.none(),
  to: Option.none(),
  grouping: Option.none(),
};
const FROM = new Date("2026-05-01T10:00:00.000Z");
const TO = new Date("2026-05-31T00:00:00.000Z");

const TOTALS = {
  TotalRequestsServed: 1,
  TotalCpuUsed: 2,
  TotalMonthlyCost: 3,
  AverageCpuTimePerExecution: 4,
};

for (const mount of MOUNTS) {
  describe(`the statistics adapter, ${mount}`, () => {
    for (const [name, query, sent] of [
      [
        "nothing asked for sends no query: the server owns the window",
        nothing,
        [],
      ],
      [
        "a start alone is sent as dateFrom, a full UTC instant",
        { ...nothing, from: Option.some(FROM) },
        [["dateFrom", "2026-05-01T10:00:00.000Z"]],
      ],
      [
        "an end alone is sent as dateTo",
        { ...nothing, to: Option.some(TO) },
        [["dateTo", "2026-05-31T00:00:00.000Z"]],
      ],
      [
        "both ends are sent each under its own name",
        { ...nothing, from: Option.some(FROM), to: Option.some(TO) },
        [
          ["dateFrom", "2026-05-01T10:00:00.000Z"],
          ["dateTo", "2026-05-31T00:00:00.000Z"],
        ],
      ],
      [
        "grouping by hour sends hourly=true",
        { ...nothing, grouping: Option.some<Grouping>("hour") },
        [["hourly", "true"]],
      ],
      [
        "grouping by day, when asked for, sends hourly=false",
        { ...nothing, grouping: Option.some<Grouping>("day") },
        [["hourly", "false"]],
      ],
    ] as const) {
      effectTest(name, () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          yield* Context.get(services, StatisticsRepository).query(
            SEEDED.alpha,
            query,
          );
          expect(
            fake.log.map((request) => [request.method, request.path]),
          ).toEqual([["GET", STATISTICS]]);
          expect(fake.log[0]?.query).toEqual(sent.map((pair) => [...pair]));
        }),
      );
    }

    for (const total of Object.keys(TOTALS)) {
      effectTest(
        `a report without ${total} is drift naming the operation and the field`,
        () =>
          Effect.gen(function* () {
            const { fake, services } = yield* scriptingOverFake(mount);
            const { [total as keyof typeof TOTALS]: _left, ...body } = TOTALS;
            fake.faults.push({
              method: "GET",
              path: STATISTICS,
              status: 200,
              body,
            });
            const failure = yield* Effect.flip(
              Context.get(services, StatisticsRepository).query(
                SEEDED.alpha,
                nothing,
              ),
            );
            expect(failure).toMatchObject({
              _tag: "ApiDrift",
              operation: OPERATION,
              status: 200,
            });
            expect(describeKnownCause(failure)).toContain(
              `${total} is missing`,
            );
          }),
      );
    }

    effectTest(
      "charts sent as null, or not at all, are a report with its totals and no bucket",
      () =>
        Effect.gen(function* () {
          for (const charts of [
            {},
            {
              RequestsServedChart: null,
              AverageCpuTimeChart: null,
              TotalCpuTimeChart: null,
            },
          ]) {
            const { fake, services } = yield* scriptingOverFake(mount);
            fake.faults.push({
              method: "GET",
              path: STATISTICS,
              status: 200,
              body: { ...TOTALS, ...charts },
            });
            expect(
              yield* Context.get(services, StatisticsRepository).query(
                SEEDED.alpha,
                nothing,
              ),
            ).toEqual({
              totalRequests: 1,
              totalCpuTimeMs: 2,
              totalMonthlyCost: 3,
              averageCpuTimeMs: 4,
              buckets: [],
            });
          }
        }),
    );

    effectTest("a server error keeps its status and the API's message", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        fake.faults.push({
          method: "GET",
          path: STATISTICS,
          status: 500,
          body: { Message: "The statistics are down." },
        });
        expect(
          yield* Effect.flip(
            Context.get(services, StatisticsRepository).query(
              SEEDED.alpha,
              nothing,
            ),
          ),
        ).toMatchObject({
          _tag: "ApiRejected",
          status: 500,
          message: "The statistics are down.",
        });
      }),
    );
  });
}

import { describe, expect } from "bun:test";
import { BunnyCompute } from "@bunny.net/api-client-effect-compute";
import {
  apiClient,
  describeKnownCause,
  NotLoggedIn,
} from "@bunny.net/effect-kit/api";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { EnvironmentRepository } from "../../environment/ports/environment-repository.ts";
import { scriptingLayer } from "../../live.ts";
import { PullZoneHostnames, pullZoneLayer } from "../../pullzone/index.ts";
import { ReleaseRepository } from "../../release/ports/release-repository.ts";
import { StatisticsRepository } from "../../statistics/ports/statistics-repository.ts";
import { SEEDED, SEEDED_ZONES } from "../../testing/account.ts";
import { createFakeApi } from "../../testing/fake-api/handler.ts";
import { CANARY } from "../../testing/fake-api/seed.ts";
import {
  MOUNTS,
  scriptingOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import { ReleaseId, ScriptId, ScriptNotFound } from "../domain/script.ts";
import { ScriptRepository } from "../ports/script-repository.ts";

/** What the HTTP adapters do that a contract cannot state: the requests they send, and each way the API can fail them. */

const scriptPath = (id: number) => `/compute/script/${id}`;

for (const mount of MOUNTS) {
  describe(`the HTTP adapters, ${mount}`, () => {
    effectTest(
      "list asks for the two creatable kinds, with linked pull zones, in one request",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          yield* Context.get(services, ScriptRepository).list;
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.query,
            ]),
          ).toEqual([
            [
              "GET",
              "/compute/script",
              [
                ["includeLinkedPullzones", "true"],
                ["type", "1"],
                ["type", "2"],
              ],
            ],
          ]);
        }),
    );

    effectTest(
      "get and listSecrets each send one request, with the account key",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          yield* Context.get(services, ScriptRepository).get(SEEDED.alpha);
          yield* Context.get(services, EnvironmentRepository).listSecrets(
            SEEDED.alpha,
          );
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.accessKey === TEST_KEY,
            ]),
          ).toEqual([
            ["GET", scriptPath(SEEDED.alpha), true],
            ["GET", `${scriptPath(SEEDED.alpha)}/secrets`, true],
          ]);
        }),
    );

    effectTest(
      "nothing the model holds of a script carries its deployment key",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount);
          const scripts = Context.get(services, ScriptRepository);
          const read = JSON.stringify([
            yield* scripts.get(SEEDED.alpha),
            yield* scripts.list,
          ]);
          expect(read.split(CANARY.deploymentKey).length - 1).toBe(0);
        }),
    );

    effectTest(
      "a key the API refuses is a rejection with status 401, for every operation of every port in both contexts",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount, "a-wrong-key");
          const nothing = {
            from: Option.none(),
            to: Option.none(),
            grouping: Option.none(),
          };
          const failures = [
            yield* Effect.flip(Context.get(services, ScriptRepository).list),
            yield* Effect.flip(
              Context.get(services, ScriptRepository).get(SEEDED.alpha),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).listSecrets(
                SEEDED.alpha,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, ReleaseRepository).list(
                SEEDED.alpha,
                Option.none(),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, StatisticsRepository).query(
                SEEDED.alpha,
                nothing,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
            ),
          ];
          expect(
            failures.map((failure) => [
              failure._tag,
              "status" in failure ? failure.status : undefined,
            ]),
          ).toEqual(Array(6).fill(["ApiRejected", 401]));
        }),
    );

    effectTest(
      "a server error is a rejection that keeps its status, not ScriptNotFound",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push(
            { method: "GET", path: scriptPath(SEEDED.alpha), status: 500 },
            {
              method: "GET",
              path: `${scriptPath(SEEDED.alpha)}/secrets`,
              status: 500,
            },
          );
          const failures = [
            yield* Effect.flip(
              Context.get(services, ScriptRepository).get(SEEDED.alpha),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).listSecrets(
                SEEDED.alpha,
              ),
            ),
          ];
          expect(failures.map((failure) => failure._tag)).toEqual([
            "ApiRejected",
            "ApiRejected",
          ]);
          expect(failures).toMatchObject([{ status: 500 }, { status: 500 }]);
        }),
    );

    effectTest(
      "a server error carries the API's own message on every read, though the spec declares the status without a body",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const down = (path: string, what: string) => ({
            method: "GET",
            path,
            status: 500,
            body: { Message: `${what} is down.` },
          });
          fake.faults.push(
            down("/compute/script", "The listing"),
            down(scriptPath(SEEDED.alpha), "The script"),
            down(`${scriptPath(SEEDED.alpha)}/secrets`, "The store"),
          );
          const scripts = Context.get(services, ScriptRepository);
          const failures = [
            yield* Effect.flip(scripts.list),
            yield* Effect.flip(scripts.get(SEEDED.alpha)),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).listSecrets(
                SEEDED.alpha,
              ),
            ),
          ];
          expect(failures).toMatchObject([
            {
              _tag: "ApiRejected",
              status: 500,
              message: "The listing is down.",
            },
            {
              _tag: "ApiRejected",
              status: 500,
              message: "The script is down.",
            },
            { _tag: "ApiRejected", status: 500, message: "The store is down." },
          ]);
        }),
    );

    effectTest(
      "a 404 that carries a message is still ScriptNotFound, with the id asked for",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: scriptPath(SEEDED.alpha),
            status: 404,
            body: { Message: "No such thing." },
          });
          expect(
            yield* Effect.flip(
              Context.get(services, ScriptRepository).get(SEEDED.alpha),
            ),
          ).toEqual(new ScriptNotFound({ id: SEEDED.alpha }));
        }),
    );

    effectTest(
      "a 404 keeps the field the API names, on each read of a script",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount);
          const missing = ScriptId.make(1999);
          const nothing = {
            from: Option.none(),
            to: Option.none(),
            grouping: Option.none(),
          };
          const expected = new ScriptNotFound({
            id: missing,
            field: "EdgeScript",
          });
          const failures = [
            yield* Effect.flip(
              Context.get(services, ScriptRepository).get(missing),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).listSecrets(missing),
            ),
            yield* Effect.flip(
              Context.get(services, ReleaseRepository).list(
                missing,
                Option.none(),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, StatisticsRepository).query(
                missing,
                nothing,
              ),
            ),
          ];
          expect(failures).toEqual([expected, expected, expected, expected]);
        }),
    );

    effectTest("a page that is not JSON is ApiGarbled", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        fake.faults.push({
          method: "GET",
          path: scriptPath(SEEDED.alpha),
          status: 200,
          body: "<html>a proxy's page</html>",
          contentType: "text/html",
        });
        const failure = yield* Effect.flip(
          Context.get(services, ScriptRepository).get(SEEDED.alpha),
        );
        expect(failure._tag).toBe("ApiGarbled");
      }),
    );

    effectTest(
      "a script the API sends without a name is drift, described by field and never by value",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: scriptPath(SEEDED.alpha),
            status: 200,
            body: {
              Id: SEEDED.alpha,
              ScriptType: 1,
              DeploymentKey: "CANARY-1",
            },
          });
          const failure = yield* Effect.flip(
            Context.get(services, ScriptRepository).get(SEEDED.alpha),
          );
          expect(failure._tag).toBe("ApiDrift");
          const described = describeKnownCause(failure) ?? "";
          expect(described).toContain("Name is missing");
          expect(described).not.toContain("CANARY-1");
        }),
    );

    effectTest("a secret the API sends without an id is drift", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        fake.faults.push({
          method: "GET",
          path: `${scriptPath(SEEDED.alpha)}/secrets`,
          status: 200,
          body: { Secrets: [{ Name: "API_TOKEN" }] },
        });
        const failure = yield* Effect.flip(
          Context.get(services, EnvironmentRepository).listSecrets(
            SEEDED.alpha,
          ),
        );
        expect(failure._tag).toBe("ApiDrift");
        expect(describeKnownCause(failure)).toContain("[0].Id is missing");
      }),
    );

    effectTest("a script kind the spec does not list is drift", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        fake.faults.push({
          method: "GET",
          path: scriptPath(SEEDED.alpha),
          status: 200,
          body: { Id: SEEDED.alpha, Name: "alpha", ScriptType: 9 },
        });
        const failure = yield* Effect.flip(
          Context.get(services, ScriptRepository).get(SEEDED.alpha),
        );
        expect(failure._tag).toBe("ApiDrift");
      }),
    );
  });
}

describe("without a credential", () => {
  effectTest(
    "every operation of every port, in both contexts, fails with NotLoggedIn and no request is sent",
    () =>
      Effect.gen(function* () {
        const fake = createFakeApi({ validKeys: [TEST_KEY] });
        const mounted = yield* fakeApi(fake.handle).inMemory;
        const loggedOut = Effect.fail(new NotLoggedIn());
        const services = yield* Layer.build(
          Layer.provide(
            Layer.merge(scriptingLayer(loggedOut), pullZoneLayer(loggedOut)),
            mounted.http,
          ),
        );
        const nothing = {
          from: Option.none(),
          to: Option.none(),
          grouping: Option.none(),
        };
        const failures = [
          yield* Effect.flip(Context.get(services, ScriptRepository).list),
          yield* Effect.flip(
            Context.get(services, ScriptRepository).get(SEEDED.alpha),
          ),
          yield* Effect.flip(
            Context.get(services, EnvironmentRepository).listSecrets(
              SEEDED.alpha,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              Option.none(),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, StatisticsRepository).query(
              SEEDED.alpha,
              nothing,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
          ),
        ];
        expect(failures.map((failure) => failure._tag)).toEqual(
          Array(6).fill("NotLoggedIn"),
        );
        // Every port of the two layers is asked above: a port added without a line here fails this count.
        expect(services.unsafeMap.size).toBe(5);
        expect(fake.log).toEqual([]);
      }),
  );
});

describe("a script that was never released", () => {
  effectTest("carries -1 for its release, which is read as no release", () =>
    Effect.gen(function* () {
      const { fake, services } = yield* scriptingOverFake("in memory");
      expect(
        fake.state.scripts.get(SEEDED.gamma)?.script.CurrentReleaseId,
      ).toBe(-1);
      const scripts = Context.get(services, ScriptRepository);
      expect(
        Option.isNone((yield* scripts.get(SEEDED.gamma)).currentRelease),
      ).toBe(true);
      expect(
        (yield* scripts.list).map((script) =>
          Option.getOrNull(script.currentRelease),
        ),
      ).toEqual([ReleaseId.make(3003), null, null]);
    }),
  );

  effectTest("zero, or no field at all, is no release either", () =>
    Effect.gen(function* () {
      for (const fields of [{ CurrentReleaseId: 0 }, {}]) {
        const { fake, services } = yield* scriptingOverFake("in memory");
        fake.faults.push({
          method: "GET",
          path: scriptPath(SEEDED.alpha),
          status: 200,
          body: { Id: SEEDED.alpha, Name: "alpha", ScriptType: 1, ...fields },
        });
        const read = yield* Context.get(services, ScriptRepository).get(
          SEEDED.alpha,
        );
        expect(Option.isNone(read.currentRelease)).toBe(true);
      }
    }),
  );
});

describe("the date workaround", () => {
  // When this fails, the generated client has learnt to read a date without a zone as UTC: delete the copies in `compute-api.ts`, their test file and this block.
  effectTest(
    "the generated client still reads a date without a zone in the machine's zone, which is why the workaround exists",
    () =>
      Effect.gen(function* () {
        const zone = process.env.TZ;
        process.env.TZ = "America/New_York";
        try {
          const fake = createFakeApi({ validKeys: [TEST_KEY] });
          const mounted = yield* fakeApi(fake.handle).inMemory;
          const generated = yield* Effect.provide(
            Effect.flatten(
              apiClient(
                BunnyCompute,
                Effect.succeed({
                  credential: Redacted.make(TEST_KEY),
                  baseUrl: mounted.baseUrl,
                }),
              ),
            ),
            mounted.http,
          );
          // Alpha's `LastModified` is seeded without a zone: 2026-03-04T05:06:07.891.
          const answer =
            yield* generated.getEdgeScriptByIdEndpointGetEdgeScriptById({
              path: { id: SEEDED.alpha },
            });
          expect(answer.value.LastModified?.toISOString()).not.toBe(
            "2026-03-04T05:06:07.891Z",
          );
        } finally {
          if (zone === undefined) delete process.env.TZ;
          else process.env.TZ = zone;
        }
      }),
  );
});

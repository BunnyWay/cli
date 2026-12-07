import { describe, expect } from "bun:test";
import { describeKnownCause, NotLoggedIn } from "@bunny.net/effect-kit/api";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Either, Layer, Option, Redacted } from "effect";
import { envName, SecretId } from "../../environment/domain/env-entry.ts";
import { EnvironmentRepository } from "../../environment/ports/environment-repository.ts";
import { scriptingLayer } from "../../live.ts";
import {
  PullZoneHostnames,
  PullZones,
  pullZoneLayer,
  pullZoneNameFrom,
  removable,
  ruleScriptFrom,
  storageOriginIdFrom,
} from "../../pullzone/index.ts";
import { ReleaseUuid } from "../../release/domain/release.ts";
import { ReleaseRepository } from "../../release/ports/release-repository.ts";
import { StatisticsRepository } from "../../statistics/ports/statistics-repository.ts";
import {
  regionCodeFrom,
  StorageZones,
  storageZoneIdFrom,
  storageZonesLayer,
  zoneNameFrom,
} from "../../storage/index.ts";
import {
  domainNamed,
  SEEDED,
  SEEDED_ZONES,
  seededAttached,
} from "../../testing/account.ts";
import { createFakeApi } from "../../testing/fake-api/handler.ts";
import { CANARY } from "../../testing/fake-api/seed.ts";
import {
  MOUNTS,
  scriptingOverFake,
  TEST_KEY,
} from "../../testing/over-fake.ts";
import {
  ReleaseId,
  ScriptCreationUnread,
  ScriptId,
  ScriptNotFound,
  VariableId,
} from "../domain/script.ts";
import { ScriptCode } from "../ports/script-code.ts";
import { ScriptRepository } from "../ports/script-repository.ts";

/** What the HTTP adapters do that a contract cannot state: the requests they send, and each way the API can fail them. */

const scriptPath = (id: number) => `/compute/script/${id}`;

/** What the operations of `PullZones` are asked with, where a case only needs them to be sent. */
const RULE_SCRIPT = Option.getOrThrow(ruleScriptFrom(1001, "alpha-standalone"));
const FRESH_PULL_ZONE = Option.getOrThrow(pullZoneNameFrom("fresh-pull-zone"));
const STORAGE_ORIGIN = Option.getOrThrow(storageOriginIdFrom(7001));

/** A script to create, for a case that needs one and does not care which. */
const NEW_SCRIPT = {
  name: "adapter-made",
  kind: "standalone",
  pullZone: Option.none(),
} as const;

/** A created script as the API answers it, with the key it must not print. */
const CREATED_ANSWER = {
  Id: 9500,
  Name: "adapter-made",
  LastModified: "2026-03-05T10:20:30.1234567Z",
  ScriptType: 1,
  CurrentReleaseId: -1,
  EdgeScriptVariables: [],
  Deleted: false,
  LinkedPullZones: [],
  Integration: null,
  DefaultHostname: null,
  SystemHostname: null,
  DeploymentKey: CANARY.deploymentKey,
  RepositoryId: null,
  IntegrationId: null,
  MonthlyCost: 0,
  MonthlyRequestCount: 0,
  MonthlyCpuTime: 0,
};

/** A value no failure may carry. */
const SECRET_VALUE = "CANARY-secret-value-do-not-print";

for (const mount of MOUNTS) {
  describe(`the HTTP adapters, ${mount}`, () => {
    effectTest(
      "create sends one request: the name, the kind as the API's number, and a pull zone only when one is asked for, named only when a name is given",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const scripts = Context.get(services, ScriptRepository);
          yield* scripts.create(NEW_SCRIPT);
          yield* scripts.create({
            name: "adapter-zoned",
            kind: "middleware",
            pullZone: Option.some({ name: Option.none() }),
          });
          yield* scripts.create({
            name: "adapter-named",
            kind: "standalone",
            pullZone: Option.some({ name: Option.some("named-zone") }),
          });
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.body,
            ]),
          ).toEqual([
            [
              "POST",
              "/compute/script",
              {
                Name: "adapter-made",
                ScriptType: 1,
                CreateLinkedPullZone: false,
              },
            ],
            [
              "POST",
              "/compute/script",
              {
                Name: "adapter-zoned",
                ScriptType: 2,
                CreateLinkedPullZone: true,
              },
            ],
            [
              "POST",
              "/compute/script",
              {
                Name: "adapter-named",
                ScriptType: 1,
                CreateLinkedPullZone: true,
                LinkedPullZoneName: "named-zone",
              },
            ],
          ]);
        }),
    );

    effectTest(
      "a creation answered with a script under a success status the spec does not declare is read",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "POST",
            path: "/compute/script",
            status: 200,
            body: CREATED_ANSWER,
          });
          const created = yield* Context.get(services, ScriptRepository).create(
            NEW_SCRIPT,
          );
          expect(created).toMatchObject({
            id: ScriptId.make(9500),
            name: "adapter-made",
            kind: "standalone",
          });
        }),
    );

    for (const status of [201, 200]) {
      effectTest(
        `a creation answered ${status} with a date of six fractional digits, or of seven, is read: both are the same instant`,
        () =>
          Effect.gen(function* () {
            const { fake, services } = yield* scriptingOverFake(mount);
            const scripts = Context.get(services, ScriptRepository);
            // Recorded: the creation answers a zoned date with six or seven fractional digits.
            const dates = [];
            for (const LastModified of [
              "2026-03-05T10:20:30.123456Z",
              "2026-03-05T10:20:30.1234567Z",
            ]) {
              fake.faults.push({
                method: "POST",
                path: "/compute/script",
                status,
                body: { ...CREATED_ANSWER, LastModified },
                times: 1,
              });
              dates.push((yield* scripts.create(NEW_SCRIPT)).lastModified);
            }
            expect(dates).toEqual([
              Option.some(new Date("2026-03-05T10:20:30.123Z")),
              Option.some(new Date("2026-03-05T10:20:30.123Z")),
            ]);
          }),
      );
    }

    for (const [what, answer] of [
      [
        "a body that is not a script, under the declared status",
        { status: 201, body: { ...CREATED_ANSWER, Id: undefined } },
      ],
      [
        "a body that is not a script, under another success status",
        { status: 200, body: { Message: CANARY.deploymentKey } },
      ],
      [
        "a page of text",
        {
          status: 201,
          body: `<html>${CANARY.deploymentKey}</html>`,
          contentType: "text/html",
        },
      ],
      [
        "JSON cut short",
        {
          status: 201,
          body: `{"Id":9500,"DeploymentKey":"${CANARY.deploymentKey}","Na`,
          contentType: "application/json",
        },
      ],
      [
        "a script whose key field is of the wrong kind",
        {
          status: 201,
          body: {
            ...CREATED_ANSWER,
            DeploymentKey: { nested: CANARY.deploymentKey },
          },
        },
      ],
      ["no body at all", { status: 204 }],
    ] as const) {
      effectTest(
        `a creation answered with success and ${what} is ScriptCreationUnread, naming the script and nothing of the answer, after one request`,
        () =>
          Effect.gen(function* () {
            const { fake, services } = yield* scriptingOverFake(mount);
            fake.faults.push({
              method: "POST",
              path: "/compute/script",
              ...answer,
            });
            const failure = yield* Effect.flip(
              Context.get(services, ScriptRepository).create(NEW_SCRIPT),
            );
            expect(failure).toEqual(
              new ScriptCreationUnread({ name: "adapter-made" }),
            );
            expect(JSON.stringify(failure)).not.toContain("CANARY");
            expect(Bun.inspect(failure)).not.toContain("CANARY");
            // It is not sent again: the script may exist.
            expect(fake.log).toHaveLength(1);
          }),
      );
    }

    effectTest(
      "a creation the API refuses, or fails, is a rejection that keeps its status and field, not ScriptCreationUnread",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const scripts = Context.get(services, ScriptRepository);
          fake.faults.push({
            method: "POST",
            path: "/compute/script",
            status: 400,
            body: {
              ErrorKey: "script.name_invalid",
              Field: "Name",
              Message: "The script name is invalid.",
            },
            times: 1,
          });
          expect(yield* Effect.flip(scripts.create(NEW_SCRIPT))).toMatchObject({
            _tag: "ApiRejected",
            status: 400,
            field: "Name",
            message: "The script name is invalid.",
          });
          // A refusal whose own body is cut short is still a refusal: nothing was created, so nothing "may exist".
          fake.faults.push({
            method: "POST",
            path: "/compute/script",
            status: 400,
            body: '{"ErrorKey":"script.na',
            contentType: "application/json",
            times: 1,
          });
          expect(yield* Effect.flip(scripts.create(NEW_SCRIPT))).toMatchObject({
            _tag: "ApiGarbled",
            status: 400,
          });
          fake.faults.push({
            method: "POST",
            path: "/compute/script",
            status: 500,
          });
          expect(yield* Effect.flip(scripts.create(NEW_SCRIPT))).toMatchObject({
            _tag: "ApiRejected",
            status: 500,
          });
        }),
    );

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
              Context.get(services, ScriptRepository).create(NEW_SCRIPT),
            ),
            yield* Effect.flip(
              Context.get(services, ScriptRepository).delete(SEEDED.gamma),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).removeVariable(
                SEEDED.alpha,
                VariableId.make(4001),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).removeSecret(
                SEEDED.alpha,
                SecretId.make(4101),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).setVariable(
                SEEDED.alpha,
                envName("A"),
                "b",
              ),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).setSecret(
                SEEDED.alpha,
                envName("A"),
                Redacted.make("b"),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, ScriptCode).upload(SEEDED.alpha, "code"),
            ),
            yield* Effect.flip(
              Context.get(services, ReleaseRepository).find(
                SEEDED.alpha,
                ReleaseId.make(3004),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, ReleaseRepository).publishLatest(
                SEEDED.alpha,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, ReleaseRepository).publish(SEEDED.alpha, {
                id: ReleaseId.make(3004),
                uuid: ReleaseUuid.make("release-uuid-3004"),
              }),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).add(
                SEEDED_ZONES.alpha,
                domainNamed("new.example.net"),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).remove(
                Either.getOrThrow(
                  removable(
                    seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
                  ),
                ),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).setForceSsl(
                seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
                false,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZoneHostnames).issueCertificate(
                seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZones).byId(
                SEEDED_ZONES.alpha,
                RULE_SCRIPT,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZones).byName(
                FRESH_PULL_ZONE,
                RULE_SCRIPT,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZones).add({
                name: FRESH_PULL_ZONE,
                storageZoneId: STORAGE_ORIGIN,
              }),
            ),
            yield* Effect.flip(
              Context.get(services, PullZones).serveFrom(
                SEEDED_ZONES.alpha,
                STORAGE_ORIGIN,
              ),
            ),
            yield* Effect.flip(
              Context.get(services, PullZones).putRule(SEEDED_ZONES.alpha, {
                action: "add",
                kind: "404",
                script: RULE_SCRIPT,
              }),
            ),
          ];
          expect(
            failures.map((failure) => [
              failure._tag,
              "status" in failure ? failure.status : undefined,
            ]),
          ).toEqual(Array(25).fill(["ApiRejected", 401]));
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
      "a 404 keeps the field the API names, on each read of a script and on its delete",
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
          // A write to a missing script keeps the field too.
          expect(
            yield* Effect.flip(
              Context.get(services, ScriptRepository).delete(missing),
            ),
          ).toEqual(expected);
        }),
    );

    effectTest(
      "each write sends the request the old command sent: its method and path, no query and no body",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const environment = Context.get(services, EnvironmentRepository);
          yield* environment.removeVariable(
            SEEDED.alpha,
            VariableId.make(4001),
          );
          yield* environment.removeSecret(SEEDED.alpha, SecretId.make(4101));
          yield* Context.get(services, ScriptRepository).delete(SEEDED.gamma);
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.query,
              request.body,
            ]),
          ).toEqual([
            ["DELETE", "/compute/script/1001/variables/4001", [], undefined],
            ["DELETE", "/compute/script/1001/secrets/4101", [], undefined],
            ["DELETE", "/compute/script/1003", [], undefined],
          ]);
        }),
    );

    effectTest(
      "each set sends the request the old command sent: PUT, the name and the value under the key of its kind, no query",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const environment = Context.get(services, EnvironmentRepository);
          yield* environment.setVariable(SEEDED.gamma, envName("fresh"), "one");
          yield* environment.setSecret(
            SEEDED.gamma,
            envName("new_token"),
            Redacted.make(SECRET_VALUE),
          );
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.query,
              request.body,
            ]),
          ).toEqual([
            [
              "PUT",
              "/compute/script/1003/variables",
              [],
              { Name: "FRESH", DefaultValue: "one" },
            ],
            [
              "PUT",
              "/compute/script/1003/secrets",
              [],
              { Name: "NEW_TOKEN", Secret: SECRET_VALUE },
            ],
          ]);
        }),
    );

    effectTest(
      "a set is done on the 200 of a creation and on the 204 of an update, and reads back one entry with the last value",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const environment = Context.get(services, EnvironmentRepository);
          yield* environment.setVariable(SEEDED.gamma, envName("FRESH"), "one");
          yield* environment.setVariable(SEEDED.gamma, envName("FRESH"), "two");
          yield* environment.setSecret(
            SEEDED.gamma,
            envName("TOKEN"),
            Redacted.make(SECRET_VALUE),
          );
          yield* environment.setSecret(
            SEEDED.gamma,
            envName("TOKEN"),
            Redacted.make(SECRET_VALUE),
          );
          expect(fake.log.map((request) => request.status)).toEqual([
            200, 204, 200, 204,
          ]);
          const script = yield* Context.get(services, ScriptRepository).get(
            SEEDED.gamma,
          );
          expect(
            script.variables.map((variable) => [
              variable.name,
              Option.getOrUndefined(variable.defaultValue),
            ]),
          ).toEqual([["FRESH", "two"]]);
        }),
    );

    effectTest(
      "no set fails on the body of its success: a 200 whose JSON fits nothing, a 201 and a 200 with no body are done; a 200 that carries text is not",
      () =>
        Effect.gen(function* () {
          for (const [status, body, done] of [
            [200, { Id: "not a number", Surprise: [1] }, true],
            [201, { anything: true }, true],
            // A declared status with no body at all.
            [200, undefined, true],
            [200, "<html>a proxy's page</html>", false],
          ] as const) {
            const { fake, services } = yield* scriptingOverFake(mount);
            for (const path of ["variables", "secrets"]) {
              fake.faults.push({
                method: "PUT",
                path: `${scriptPath(SEEDED.gamma)}/${path}`,
                status,
                body,
                ...(typeof body === "string"
                  ? { contentType: "text/html" }
                  : {}),
              });
            }
            const environment = Context.get(services, EnvironmentRepository);
            const outcomes = [
              yield* Effect.either(
                environment.setVariable(SEEDED.gamma, envName("A"), "b"),
              ),
              yield* Effect.either(
                environment.setSecret(
                  SEEDED.gamma,
                  envName("A"),
                  Redacted.make(SECRET_VALUE),
                ),
              ),
            ];
            expect(outcomes.map(Either.isRight)).toEqual([done, done]);
          }
        }),
    );

    effectTest(
      "a set on a script that does not exist is ScriptNotFound with the API's field",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount);
          const environment = Context.get(services, EnvironmentRepository);
          const missing = ScriptId.make(1999);
          const expected = new ScriptNotFound({
            id: missing,
            field: "EdgeScript",
          });
          expect([
            yield* Effect.flip(
              environment.setVariable(missing, envName("A"), "b"),
            ),
            yield* Effect.flip(
              environment.setSecret(missing, envName("A"), Redacted.make("b")),
            ),
          ]).toEqual([expected, expected]);
        }),
    );

    effectTest(
      "a set the API refuses keeps its status and message, and no failure of setSecret holds the value",
      () =>
        Effect.gen(function* () {
          const failures: unknown[] = [];
          for (const fault of [
            { status: 400, body: { Message: "That name is taken." } },
            { status: 500, body: { Message: "The store is down." } },
            { status: 200, body: "<html>a proxy's page</html>" },
            { status: 200, body: '{"cut' },
          ]) {
            const { fake, services } = yield* scriptingOverFake(mount);
            fake.faults.push({
              method: "PUT",
              path: `${scriptPath(SEEDED.gamma)}/secrets`,
              ...fault,
              ...(typeof fault.body === "string"
                ? {
                    contentType: fault.body.startsWith("<")
                      ? "text/html"
                      : "application/json",
                  }
                : {}),
            });
            const failure = yield* Effect.flip(
              Context.get(services, EnvironmentRepository).setSecret(
                SEEDED.gamma,
                envName("TOKEN"),
                Redacted.make(SECRET_VALUE),
              ),
            );
            failures.push(failure);
            expect(
              `${Bun.inspect(failure, { depth: 12 })}${describeKnownCause(failure)}${JSON.stringify(failure)}`.split(
                SECRET_VALUE,
              ).length - 1,
            ).toBe(0);
          }
          expect(failures).toMatchObject([
            {
              _tag: "ApiRejected",
              status: 400,
              message: "That name is taken.",
            },
            { _tag: "ApiRejected", status: 500, message: "The store is down." },
            { _tag: "ApiGarbled" },
            { _tag: "ApiGarbled" },
          ]);
        }),
    );

    effectTest(
      "a remove the API refuses with a 404 stays the API's rejection, with its status, field and sentence",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount);
          const environment = Context.get(services, EnvironmentRepository);
          const failures = [
            yield* Effect.flip(
              environment.removeVariable(SEEDED.alpha, VariableId.make(9999)),
            ),
            yield* Effect.flip(
              environment.removeSecret(SEEDED.alpha, SecretId.make(9999)),
            ),
            // The script itself is missing: the same answer, which is why no domain error is made of it.
            yield* Effect.flip(
              environment.removeVariable(SEEDED.missing, VariableId.make(4001)),
            ),
          ];
          expect(failures).toMatchObject([
            {
              _tag: "ApiRejected",
              status: 404,
              field: "EdgeScript",
              message: "The requested environment variable was not found",
            },
            {
              _tag: "ApiRejected",
              status: 404,
              field: "EdgeScript",
              message: "The requested secret was not found",
            },
            { _tag: "ApiRejected", status: 404, field: "EdgeScript" },
          ]);
        }),
    );

    effectTest(
      "a write answered with a success status the spec does not declare is done all the same",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          // The generated operations declare 204 alone; a 200 with a body nobody expects must not send the person to delete twice.
          const strange = { status: 200, body: { Unexpected: ["shape"] } };
          fake.faults.push(
            { method: "DELETE", path: /\/variables\/\d+$/, ...strange },
            { method: "DELETE", path: /\/secrets\/\d+$/, ...strange },
            { method: "DELETE", path: "/compute/script/1003", ...strange },
          );
          const environment = Context.get(services, EnvironmentRepository);
          yield* environment.removeVariable(
            SEEDED.alpha,
            VariableId.make(4001),
          );
          yield* environment.removeSecret(SEEDED.alpha, SecretId.make(4101));
          yield* Context.get(services, ScriptRepository).delete(SEEDED.gamma);
          expect(fake.log.map((request) => request.status)).toEqual([
            200, 200, 200,
          ]);
        }),
    );

    effectTest(
      "a 2xx that carries text is not the API's yes: a proxy's page, or JSON cut short, leaves the write a failure",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const page = {
            status: 200,
            body: "<html><body>Access denied by proxy</body></html>",
            contentType: "text/html",
          };
          fake.faults.push(
            { method: "DELETE", path: "/compute/script/1003", ...page },
            { method: "DELETE", path: /\/variables\/\d+$/, ...page },
            {
              method: "DELETE",
              path: /\/secrets\/\d+$/,
              status: 200,
              body: '{"cut":"sho',
              contentType: "application/json",
            },
          );
          const environment = Context.get(services, EnvironmentRepository);
          const failures = [
            yield* Effect.flip(
              Context.get(services, ScriptRepository).delete(SEEDED.gamma),
            ),
            yield* Effect.flip(
              environment.removeVariable(SEEDED.alpha, VariableId.make(4001)),
            ),
            yield* Effect.flip(
              environment.removeSecret(SEEDED.alpha, SecretId.make(4101)),
            ),
          ];
          expect(failures.map((failure) => failure._tag)).toEqual([
            "ApiDrift",
            "ApiDrift",
            "ApiDrift",
          ]);
        }),
    );

    effectTest(
      "a 2xx with no body at all, declared or not, is a write done",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push(
            { method: "DELETE", path: "/compute/script/1003", status: 201 },
            { method: "DELETE", path: /\/variables\/\d+$/, status: 202 },
          );
          yield* Context.get(services, ScriptRepository).delete(SEEDED.gamma);
          yield* Context.get(services, EnvironmentRepository).removeVariable(
            SEEDED.alpha,
            VariableId.make(4001),
          );
        }),
    );

    effectTest(
      "a write answered with a failure status is a failure, declared or not",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push(
            { method: "DELETE", path: "/compute/script/1003", status: 500 },
            { method: "DELETE", path: /\/variables\/\d+$/, status: 418 },
          );
          const failures = [
            yield* Effect.flip(
              Context.get(services, ScriptRepository).delete(SEEDED.gamma),
            ),
            yield* Effect.flip(
              Context.get(services, EnvironmentRepository).removeVariable(
                SEEDED.alpha,
                VariableId.make(4001),
              ),
            ),
          ];
          expect(
            failures.map((failure) =>
              "status" in failure ? failure.status : failure._tag,
            ),
          ).toEqual([500, 418]);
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
    "every operation of every port that speaks to the API, in the three contexts, fails with NotLoggedIn and no request is sent",
    () =>
      Effect.gen(function* () {
        const fake = createFakeApi({ validKeys: [TEST_KEY] });
        const mounted = yield* fakeApi(fake.handle).inMemory;
        const loggedOut = Effect.fail(new NotLoggedIn());
        const services = yield* Layer.build(
          Layer.provide(
            Layer.mergeAll(
              scriptingLayer(loggedOut),
              pullZoneLayer(loggedOut),
              storageZonesLayer(loggedOut),
            ),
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
            Context.get(services, ScriptRepository).create(NEW_SCRIPT),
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
            Context.get(services, ScriptRepository).delete(SEEDED.gamma),
          ),
          yield* Effect.flip(
            Context.get(services, EnvironmentRepository).removeVariable(
              SEEDED.alpha,
              VariableId.make(4001),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, EnvironmentRepository).removeSecret(
              SEEDED.alpha,
              SecretId.make(4101),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, EnvironmentRepository).setVariable(
              SEEDED.alpha,
              envName("A"),
              "b",
            ),
          ),
          yield* Effect.flip(
            Context.get(services, EnvironmentRepository).setSecret(
              SEEDED.alpha,
              envName("A"),
              Redacted.make("b"),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, ScriptCode).upload(SEEDED.alpha, "code"),
          ),
          yield* Effect.flip(
            Context.get(services, ReleaseRepository).find(
              SEEDED.alpha,
              ReleaseId.make(3004),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, ReleaseRepository).publishLatest(
              SEEDED.alpha,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, ReleaseRepository).publish(SEEDED.alpha, {
              id: ReleaseId.make(3004),
              uuid: ReleaseUuid.make("release-uuid-3004"),
            }),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).list(SEEDED_ZONES.alpha),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).add(
              SEEDED_ZONES.alpha,
              domainNamed("new.example.net"),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).remove(
              Either.getOrThrow(
                removable(
                  seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
                ),
              ),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).setForceSsl(
              seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
              false,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZoneHostnames).issueCertificate(
              seededAttached(SEEDED_ZONES.alpha, "plain.example.org"),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZones).byId(
              SEEDED_ZONES.alpha,
              RULE_SCRIPT,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZones).byName(
              FRESH_PULL_ZONE,
              RULE_SCRIPT,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZones).add({
              name: FRESH_PULL_ZONE,
              storageZoneId: STORAGE_ORIGIN,
            }),
          ),
          yield* Effect.flip(
            Context.get(services, PullZones).serveFrom(
              SEEDED_ZONES.alpha,
              STORAGE_ORIGIN,
            ),
          ),
          yield* Effect.flip(
            Context.get(services, PullZones).putRule(SEEDED_ZONES.alpha, {
              action: "add",
              kind: "404",
              script: RULE_SCRIPT,
            }),
          ),
          yield* Effect.flip(
            Context.get(services, StorageZones).byName(
              Either.getOrThrow(zoneNameFrom("assets")),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, StorageZones).byId(
              Option.getOrThrow(storageZoneIdFrom(7001)),
            ),
          ),
          yield* Effect.flip(
            Context.get(services, StorageZones).add(
              Either.getOrThrow(zoneNameFrom("fresh-zone")),
              Option.getOrThrow(regionCodeFrom("DE")),
            ),
          ),
        ];
        expect(failures.map((failure) => failure._tag)).toEqual(
          Array(28).fill("NotLoggedIn"),
        );
        // Every port of the three layers is asked above: a port added without a line here fails this count.
        expect(services.unsafeMap.size).toBe(8);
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

describe("a script's date", () => {
  effectTest(
    "sent as the zero date or left out is no date, read alone and in the listing",
    () =>
      Effect.gen(function* () {
        for (const fields of [{ LastModified: "0001-01-01T00:00:00" }, {}]) {
          const { fake, services } = yield* scriptingOverFake("in memory");
          const body = { Id: SEEDED.alpha, Name: "alpha", ScriptType: 1 };
          fake.faults.push(
            {
              method: "GET",
              path: scriptPath(SEEDED.alpha),
              status: 200,
              body: { ...body, ...fields },
            },
            {
              method: "GET",
              path: "/compute/script",
              status: 200,
              body: { Items: [{ ...body, ...fields }] },
            },
          );
          const scripts = Context.get(services, ScriptRepository);
          const read = yield* scripts.get(SEEDED.alpha);
          const listed = yield* scripts.list;
          expect(Option.isNone(read.lastModified)).toBe(true);
          expect(listed.map((one) => Option.isNone(one.lastModified))).toEqual([
            true,
          ]);
        }
      }),
  );

  // The generated client hands any text but the zone-less ISO form to `new Date`, so forms the API does not
  // write are read where the adapter's own parser refused them until compute 1.3. Words are still refused.
  effectTest(
    "in a form the API does not write is read when `new Date` reads it, and is drift when it does not",
    () =>
      Effect.gen(function* () {
        const read = (LastModified: string) =>
          Effect.gen(function* () {
            const { fake, services } = yield* scriptingOverFake("in memory");
            fake.faults.push({
              method: "GET",
              path: scriptPath(SEEDED.alpha),
              status: 200,
              body: {
                Id: SEEDED.alpha,
                Name: "alpha",
                ScriptType: 1,
                LastModified,
              },
            });
            return yield* Effect.either(
              Context.get(services, ScriptRepository).get(SEEDED.alpha),
            );
          });
        const dateOnly = yield* read("2026-03-04");
        expect(
          Either.isRight(dateOnly) &&
            Option.getOrUndefined(dateOnly.right.lastModified)?.toISOString(),
        ).toBe("2026-03-04T00:00:00.000Z");
        const words = yield* read("last week");
        expect(Either.isLeft(words) && words.left._tag).toBe("ApiDrift");
      }),
  );
});

describe("a date without a zone", () => {
  // The API writes most dates that way and means UTC. The generated client reads them so since compute 1.3.
  effectTest("is read as UTC, whatever the machine's zone", () => {
    const zone = process.env.TZ;
    return Effect.gen(function* () {
      const seen: (string | undefined)[] = [];
      for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
        process.env.TZ = tz;
        const { services } = yield* scriptingOverFake("in memory");
        // Alpha's `LastModified` is seeded without a zone: 2026-03-04T05:06:07.891.
        const script = yield* Context.get(services, ScriptRepository).get(
          SEEDED.alpha,
        );
        seen.push(Option.getOrUndefined(script.lastModified)?.toISOString());
      }
      expect(seen).toEqual(Array(3).fill("2026-03-04T05:06:07.891Z"));
    }).pipe(
      // A `finally` around a `yield*` does not run when the effect fails.
      Effect.ensuring(
        Effect.sync(() => {
          if (zone === undefined) delete process.env.TZ;
          else process.env.TZ = zone;
        }),
      ),
    );
  });
});

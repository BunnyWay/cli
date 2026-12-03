import { describe, expect } from "bun:test";
import { describeCause, describeKnownCause } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Option } from "effect";
import { EnvironmentRepository } from "../../environment/ports/environment-repository.ts";
import { SEEDED } from "../../testing/account.ts";
import { scriptingOverFake } from "../../testing/over-fake.ts";
import { ScriptId } from "../domain/script.ts";
import { ScriptRepository } from "../ports/script-repository.ts";

/**
 * What an adapter needs of an answer, and what it lets pass. Each case
 * replaces one answer of the fake API, and names the operation, the status
 * and the field a drift must report, or the value the model must hold.
 */

const SECRET_VALUE = "CANARY-value-in-a-broken-answer";
const ALPHA = `/compute/script/${SEEDED.alpha}`;

const GET = "getEdgeScriptByIdEndpointGetEdgeScriptById";
const LIST = "listEdgeScriptsEndpointListEdgeScriptsByAccount";
const SECRETS = "listEdgeScriptSecretsEndpointListEdgeScriptSecrets";

const answered = (path: string, body: unknown) =>
  Effect.map(scriptingOverFake("in memory"), ({ fake, services }) => {
    fake.faults.push({ method: "GET", path, status: 200, body });
    return {
      scripts: Context.get(services, ScriptRepository),
      environment: Context.get(services, EnvironmentRepository),
    };
  });

const script = (fields: object) => ({
  Id: SEEDED.alpha,
  Name: "alpha",
  ScriptType: 1,
  ...fields,
});

describe("get", () => {
  for (const [name, body, field] of [
    [
      "a script without an id",
      { Name: "alpha", ScriptType: 1 },
      "Id is missing",
    ],
    [
      "a script without a name",
      { Id: SEEDED.alpha, ScriptType: 1 },
      "Name is missing",
    ],
    [
      "a script without a kind",
      { Id: SEEDED.alpha, Name: "alpha" },
      "ScriptType is missing",
    ],
    ["a script whose id is a fraction", script({ Id: 1.5 }), "Id is not"],
    [
      "a variable without a name",
      script({ EdgeScriptVariables: [{ Id: 1 }] }),
      "EdgeScriptVariables[0].Name is missing",
    ],
    [
      "a variable without an id",
      script({ EdgeScriptVariables: [{ Name: "A" }] }),
      "EdgeScriptVariables[0].Id is missing",
    ],
    [
      "a variable whose id is a fraction",
      script({ EdgeScriptVariables: [{ Id: 1.5, Name: "A" }] }),
      "EdgeScriptVariables[0].Id is not",
    ],
  ] as const) {
    effectTest(
      `${name} is drift naming the operation, the status and the field`,
      () =>
        Effect.gen(function* () {
          const { scripts } = yield* answered(ALPHA, body);
          const failure = yield* Effect.flip(scripts.get(SEEDED.alpha));
          expect(failure).toMatchObject({
            _tag: "ApiDrift",
            operation: GET,
            status: 200,
          });
          expect(describeKnownCause(failure)).toContain(field);
        }),
    );
  }

  for (const [name, zone, field] of [
    [
      "a linked pull zone without a hostname",
      { Id: 9, PullZoneName: "zone" },
      "LinkedPullZones[0].DefaultHostname is missing",
    ],
    [
      "a linked pull zone without a name",
      { Id: 9, DefaultHostname: "zone.b-cdn.test" },
      "LinkedPullZones[0].PullZoneName is missing",
    ],
    [
      "a linked pull zone without an id",
      { PullZoneName: "zone", DefaultHostname: "zone.b-cdn.test" },
      "LinkedPullZones[0].Id is missing",
    ],
  ] as const) {
    effectTest(`${name} is drift naming the field`, () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered(
          ALPHA,
          script({ LinkedPullZones: [zone] }),
        );
        const failure = yield* Effect.flip(scripts.get(SEEDED.alpha));
        expect(failure).toMatchObject({ _tag: "ApiDrift", operation: GET });
        expect(describeKnownCause(failure)).toContain(field);
      }),
    );
  }

  effectTest(
    "a script tied to a repository by its ids alone, as production lists them, has an integration with neither of its parts",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered(
          ALPHA,
          script({ IntegrationId: 7, RepositoryId: 9, Integration: null }),
        );
        const integration = Option.getOrThrow(
          (yield* scripts.get(SEEDED.alpha)).integration,
        );
        expect(integration.id).toBe(7);
        expect(Option.getOrThrow(integration.repositoryId)).toBe(9);
        expect(Option.isNone(integration.repository)).toBe(true);
        expect(Option.isNone(integration.deploy)).toBe(true);
      }),
  );

  effectTest(
    "what the API leaves out of a script reads as nothing, nought or no: dates, hostnames, zones, usage, and an integration's flags",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered(
          ALPHA,
          script({
            IntegrationId: 7,
            Integration: { RepositorySettings: {}, DeployConfiguration: {} },
          }),
        );
        const read = yield* scripts.get(SEEDED.alpha);
        expect(read.monthly).toEqual({ requests: 0, cpuTimeMs: 0, cost: 0 });
        expect(read.pullZones).toEqual([]);
        expect([
          Option.isNone(read.lastModified),
          Option.isNone(read.defaultHostname),
          Option.isNone(read.systemHostname),
          Option.isNone(read.currentRelease),
        ]).toEqual([true, true, true, true]);
        const integration = Option.getOrThrow(read.integration);
        expect(integration.id).toBe(7);
        expect(Option.isNone(integration.repositoryId)).toBe(true);
        expect(Option.getOrThrow(integration.repository).private).toBe(false);
        expect(Option.getOrThrow(integration.deploy).createWorkflow).toBe(
          false,
        );
      }),
  );

  effectTest(
    "an integration's flags are read when sent, and with no integration id there is no integration",
    () =>
      Effect.gen(function* () {
        const parts = {
          Integration: {
            RepositorySettings: { Private: true },
            DeployConfiguration: { CreateWorkflow: true },
          },
        };
        const withId = yield* answered(
          ALPHA,
          script({ IntegrationId: 7, MonthlyCost: 1.5, ...parts }),
        );
        const read = yield* withId.scripts.get(SEEDED.alpha);
        const integration = Option.getOrThrow(read.integration);
        expect(Option.getOrThrow(integration.repository).private).toBe(true);
        expect(Option.getOrThrow(integration.deploy).createWorkflow).toBe(true);
        expect(read.monthly.cost).toBe(1.5);
        // A repository id alone does not make an integration either.
        const without = yield* answered(
          ALPHA,
          script({ RepositoryId: 9, ...parts }),
        );
        expect(
          Option.isNone((yield* without.scripts.get(SEEDED.alpha)).integration),
        ).toBe(true);
      }),
  );

  effectTest(
    "a field of the wrong kind is drift, and no description of it holds the value found",
    () =>
      Effect.gen(function* () {
        // A deployment key that is not text: the client's own failure quotes it.
        const { scripts } = yield* answered(
          ALPHA,
          script({ DeploymentKey: [SECRET_VALUE] }),
        );
        const failure = yield* Effect.flip(scripts.get(SEEDED.alpha));
        expect(failure._tag).toBe("ApiDrift");
        // The control: the raw cause does hold it, so the counts below can fail.
        expect(
          Bun.inspect("cause" in failure ? failure.cause : undefined).split(
            SECRET_VALUE,
          ).length - 1,
        ).toBeGreaterThan(0);
        expect(describeKnownCause(failure)).toContain("DeploymentKey");
        for (const described of [
          describeKnownCause(failure) ?? "",
          describeCause(failure),
        ]) {
          expect(described.split(SECRET_VALUE).length - 1).toBe(0);
        }
      }),
  );

  effectTest(
    "no variables sent, as null or not at all, is a script with none",
    () =>
      Effect.gen(function* () {
        for (const fields of [{ EdgeScriptVariables: null }, {}]) {
          const { scripts } = yield* answered(ALPHA, script(fields));
          expect((yield* scripts.get(SEEDED.alpha)).variables).toEqual([]);
        }
      }),
  );

  effectTest(
    "a variable is required only when the answer says so, and has no value unless one is sent",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered(
          ALPHA,
          script({
            EdgeScriptVariables: [
              { Id: 1, Name: "BARE" },
              { Id: 2, Name: "NULL", Required: false, DefaultValue: null },
              { Id: 3, Name: "FULL", Required: true, DefaultValue: "" },
            ],
          }),
        );
        expect(
          (yield* scripts.get(SEEDED.alpha)).variables.map((variable) => [
            variable.name,
            variable.required,
            Option.getOrElse(variable.defaultValue, () => "<none>"),
          ]),
        ).toEqual([
          ["BARE", false, "<none>"],
          ["NULL", false, "<none>"],
          ["FULL", true, ""],
        ]);
      }),
  );
});

describe("list", () => {
  effectTest(
    "a script without a name is drift naming the listing, not the single read",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered("/compute/script", {
          Items: [
            { Id: 1, Name: "a", ScriptType: 1 },
            { Id: 2, ScriptType: 2 },
          ],
        });
        const failure = yield* Effect.flip(scripts.list);
        expect(failure).toMatchObject({
          _tag: "ApiDrift",
          operation: LIST,
          status: 200,
        });
        expect(describeKnownCause(failure)).toContain("[1].Name is missing");
      }),
  );

  effectTest(
    "a linked pull zone without a hostname is drift on the listing too, naming the script's place and the field",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered("/compute/script", {
          Items: [
            { Id: 1, Name: "a", ScriptType: 1 },
            {
              Id: 2,
              Name: "b",
              ScriptType: 2,
              LinkedPullZones: [{ Id: 9, PullZoneName: "zone" }],
            },
          ],
        });
        const failure = yield* Effect.flip(scripts.list);
        expect(failure).toMatchObject({ _tag: "ApiDrift", operation: LIST });
        expect(describeKnownCause(failure)).toContain(
          "[1].LinkedPullZones[0].DefaultHostname is missing",
        );
      }),
  );

  effectTest("no items, as null or not at all, is an empty listing", () =>
    Effect.gen(function* () {
      for (const body of [{ Items: null }, {}]) {
        const { scripts } = yield* answered("/compute/script", body);
        expect(yield* scripts.list).toEqual([]);
      }
    }),
  );

  effectTest(
    "a DNS script the API sends although it was not asked for is left out",
    () =>
      Effect.gen(function* () {
        const { scripts } = yield* answered("/compute/script", {
          Items: [
            { Id: 1, Name: "dns-one", ScriptType: 0 },
            { Id: 2, Name: "kept", ScriptType: 2 },
          ],
        });
        expect(
          (yield* scripts.list).map(({ id, name, kind }) => ({
            id,
            name,
            kind,
          })),
        ).toEqual([{ id: ScriptId.make(2), name: "kept", kind: "middleware" }]);
      }),
  );
});

describe("listSecrets", () => {
  for (const [name, secrets, field] of [
    ["a secret without a name", [{ Id: 1 }], "[0].Name is missing"],
    ["a secret without an id", [{ Name: "A" }], "[0].Id is missing"],
    [
      "a secret whose id is a fraction",
      [{ Id: 1.5, Name: "A" }],
      "[0].Id is not",
    ],
  ] as const) {
    effectTest(
      `${name} is drift naming the operation, the status and the field`,
      () =>
        Effect.gen(function* () {
          const { environment } = yield* answered(`${ALPHA}/secrets`, {
            Secrets: secrets,
          });
          const failure = yield* Effect.flip(
            environment.listSecrets(SEEDED.alpha),
          );
          expect(failure).toMatchObject({
            _tag: "ApiDrift",
            operation: SECRETS,
            status: 200,
          });
          expect(describeKnownCause(failure)).toContain(field);
        }),
    );
  }

  effectTest("no secrets, as null or not at all, is none", () =>
    Effect.gen(function* () {
      for (const body of [{ Secrets: null }, {}]) {
        const { environment } = yield* answered(`${ALPHA}/secrets`, body);
        expect(yield* environment.listSecrets(SEEDED.alpha)).toEqual([]);
      }
    }),
  );
});

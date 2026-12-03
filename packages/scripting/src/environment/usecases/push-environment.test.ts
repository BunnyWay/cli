import { expect } from "bun:test";
import { ApiRejected } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Option, Redacted } from "effect";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryEnvironmentRepository } from "../../testing/memory/environment-repository.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { type EnvName, envName } from "../domain/env-entry.ts";
import { pushPlan } from "../domain/push-plan.ts";
import {
  EnvironmentRepository,
  type EnvironmentRepositoryService,
} from "../ports/environment-repository.ts";
import { listEnvironment } from "./list-environment.ts";
import { pushEnvironment, pushToScript } from "./push-environment.ts";
import { setEntry, setScriptEntry } from "./set-entry.ts";

const world = (
  change: (
    repository: EnvironmentRepositoryService,
  ) => EnvironmentRepositoryService = (repository) => repository,
) => {
  const store = memoryStore(seededAccount());
  const scripts = memoryScriptRepository(store);
  const repository = change(memoryEnvironmentRepository(store));
  const run = <A, E>(
    effect: Effect.Effect<A, E, EnvironmentRepository | ScriptRepository>,
  ) =>
    effect.pipe(
      Effect.provideService(EnvironmentRepository, repository),
      Effect.provideService(ScriptRepository, scripts),
    );
  const environment = (script: typeof SEEDED.alpha) =>
    run(Effect.flatMap(scripts.get(script), listEnvironment));
  return { run, environment, scripts, repository };
};

const down = new ApiRejected({
  operation: "an operation",
  status: 500,
  message: "The store is down.",
});

effectTest(
  "a push creates, updates and skips as planned, and each outcome says which",
  () =>
    Effect.gen(function* () {
      const { run, environment, scripts, repository } = world();
      // Alpha holds the variable GREETING and the secret API_TOKEN.
      const plan = pushPlan(
        [
          { key: "greeting", value: "salut" },
          { key: "FRESH", value: "new" },
          { key: "API_TOKEN", value: "as a variable" },
          { key: "NEW_TOKEN", value: "hidden" },
        ],
        new Set(["NEW_TOKEN"]),
        yield* environment(SEEDED.alpha),
      );
      const started: EnvName[] = [];
      const outcomes = yield* run(
        pushEnvironment(SEEDED.alpha, plan, (name) =>
          Effect.sync(() => {
            started.push(name);
          }),
        ),
      );
      expect(outcomes).toEqual([
        { _tag: "Updated", name: envName("GREETING"), secret: false },
        { _tag: "Created", name: envName("FRESH"), secret: false },
        {
          _tag: "Skipped",
          name: envName("API_TOKEN"),
          secret: false,
          heldAs: "Secret",
        },
        { _tag: "Created", name: envName("NEW_TOKEN"), secret: true },
      ]);
      // A skipped entry is not started.
      expect(started.map(String)).toEqual(["GREETING", "FRESH", "NEW_TOKEN"]);
      const after = yield* scripts.get(SEEDED.alpha);
      const value = (name: string) =>
        after.variables
          .filter((variable) => variable.name === name)
          .map((variable) => Option.getOrUndefined(variable.defaultValue));
      expect(value("GREETING")).toEqual(["salut"]);
      expect(value("FRESH")).toEqual(["new"]);
      expect(value("API_TOKEN")).toEqual([]);
      expect(
        (yield* repository.listSecrets(SEEDED.alpha)).map((one) => one.name),
      ).toContain("NEW_TOKEN");
    }),
);

effectTest(
  "an entry that fails is an outcome carrying the failure, and the rest are still sent",
  () =>
    Effect.gen(function* () {
      const { run, scripts } = world((repository) => ({
        ...repository,
        setVariable: (script, name, value) =>
          name === "TWO"
            ? Effect.fail(down)
            : repository.setVariable(script, name, value),
        setSecret: () => Effect.fail(down),
      }));
      const plan = pushPlan(
        [
          { key: "ONE", value: "1" },
          { key: "TWO", value: "2" },
          { key: "A_TOKEN", value: "CANARY-secret-value" },
          { key: "FOUR", value: "4" },
        ],
        new Set(["A_TOKEN"]),
        [],
      );
      const outcomes = yield* run(pushEnvironment(SEEDED.gamma, plan));
      expect(outcomes.map((outcome) => outcome._tag)).toEqual([
        "Created",
        "Failed",
        "Failed",
        "Created",
      ]);
      expect(outcomes[1]).toMatchObject({ name: "TWO", failure: down });
      expect(Bun.inspect(outcomes, { depth: 12 })).not.toContain(
        "CANARY-secret-value",
      );
      expect(
        (yield* scripts.get(SEEDED.gamma)).variables.map((one) => one.name),
      ).toEqual(["ONE", "FOUR"]);
    }),
);

effectTest("an empty plan sends nothing and gives no outcome", () =>
  Effect.gen(function* () {
    const { run } = world(() => {
      throw new Error("no port is built for an empty plan");
    });
    expect(yield* run(pushEnvironment(SEEDED.gamma, []))).toEqual([]);
  }).pipe(Effect.catchAllDefect(() => Effect.void)),
);

effectTest(
  "setting one name is refused when the other kind holds it, in both directions, and nothing is sent",
  () =>
    Effect.gen(function* () {
      const { run, environment, scripts } = world();
      const entries = yield* environment(SEEDED.alpha);
      const asSecret = yield* Effect.flip(
        run(
          setEntry(SEEDED.alpha, entries, {
            secret: true,
            name: envName("greeting"),
            value: Redacted.make("x"),
          }),
        ),
      );
      const asVariable = yield* Effect.flip(
        run(
          setEntry(SEEDED.alpha, entries, {
            secret: false,
            name: envName("api_token"),
            value: "x",
          }),
        ),
      );
      expect([asSecret, asVariable]).toMatchObject([
        { _tag: "EnvNameConflict", name: "GREETING", heldAs: "Variable" },
        { _tag: "EnvNameConflict", name: "API_TOKEN", heldAs: "Secret" },
      ]);
      expect(
        (yield* scripts.get(SEEDED.alpha)).variables.map((one) => one.name),
      ).not.toContain("API_TOKEN");
    }),
);

effectTest(
  "setting a name nothing else holds sends it by the route of its kind",
  () =>
    Effect.gen(function* () {
      const { run, scripts, repository } = world();
      yield* run(
        setEntry(SEEDED.gamma, [], {
          secret: false,
          name: envName("plain"),
          value: "v",
        }),
      );
      yield* run(
        setEntry(SEEDED.gamma, [], {
          secret: true,
          name: envName("hidden"),
          value: Redacted.make("v"),
        }),
      );
      expect(
        (yield* scripts.get(SEEDED.gamma)).variables.map((one) => one.name),
      ).toEqual(["PLAIN"]);
      expect(
        (yield* repository.listSecrets(SEEDED.gamma)).map((one) => one.name),
      ).toEqual(["HIDDEN"]);
    }),
);

effectTest(
  "a refused set never starts its write, and a set that passes starts it once",
  () =>
    Effect.gen(function* () {
      const { run, environment } = world();
      const entries = yield* environment(SEEDED.alpha);
      let started = 0;
      const onWrite = Effect.sync(() => {
        started += 1;
      });
      yield* Effect.flip(
        run(
          setEntry(
            SEEDED.alpha,
            entries,
            {
              secret: true,
              name: envName("greeting"),
              value: Redacted.make("x"),
            },
            onWrite,
          ),
        ),
      );
      expect(started).toBe(0);
      yield* run(
        setEntry(
          SEEDED.alpha,
          entries,
          { secret: false, name: envName("fresh"), value: "x" },
          onWrite,
        ),
      );
      expect(started).toBe(1);
    }),
);

effectTest(
  "a conflict made after the environment was read is not seen: the set is sent, and the API holds both",
  () =>
    Effect.gen(function* () {
      const { run, environment, scripts, repository } = world();
      const read = yield* environment(SEEDED.gamma);
      // Someone else gives the script a secret of that name meanwhile.
      yield* repository.setSecret(
        SEEDED.gamma,
        envName("shared"),
        Redacted.make("theirs"),
      );
      yield* run(
        setEntry(SEEDED.gamma, read, {
          secret: false,
          name: envName("shared"),
          value: "ours",
        }),
      );
      expect(
        (yield* scripts.get(SEEDED.gamma)).variables.map((one) => one.name),
      ).toEqual(["SHARED"]);
      expect(
        (yield* repository.listSecrets(SEEDED.gamma)).map((one) => one.name),
      ).toEqual(["SHARED"]);
    }),
);

effectTest(
  "entries are written one after the other, in the plan's order: a write starts when the one before has ended",
  () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const { run } = world((repository) => ({
        ...repository,
        setVariable: (_script, name) =>
          Effect.gen(function* () {
            seen.push(`start ${name}`);
            // Give way, so that writes running side by side would interleave.
            yield* Effect.yieldNow();
            yield* Effect.yieldNow();
            seen.push(`end ${name}`);
          }),
      }));
      const plan = pushPlan(
        [
          { key: "ONE", value: "1" },
          { key: "TWO", value: "2" },
          { key: "THREE", value: "3" },
        ],
        new Set(),
        [],
      );
      yield* run(pushEnvironment(SEEDED.gamma, plan));
      expect(seen).toEqual([
        "start ONE",
        "end ONE",
        "start TWO",
        "end TWO",
        "start THREE",
        "end THREE",
      ]);
    }),
);

effectTest(
  "pushing to a script reads its secrets, plans against them and carries the plan out",
  () =>
    Effect.gen(function* () {
      const { run, scripts } = world();
      const alpha = yield* scripts.get(SEEDED.alpha);
      const outcomes = yield* run(
        pushToScript(
          alpha,
          [
            { key: "greeting", value: "salut" },
            { key: "API_TOKEN", value: "plain" },
          ],
          new Set(),
        ),
      );
      // API_TOKEN is a secret of alpha, known only by reading its secrets.
      expect(outcomes.map((outcome) => outcome._tag)).toEqual([
        "Updated",
        "Skipped",
      ]);
    }),
);

effectTest("pushing nothing to a script reads nothing", () =>
  Effect.gen(function* () {
    const { run } = world((repository) => ({
      ...repository,
      listSecrets: () => Effect.die("listSecrets was reached"),
    }));
    expect(
      yield* run(
        pushToScript({ id: SEEDED.alpha, variables: [] }, [], new Set()),
      ),
    ).toEqual([]);
  }),
);

effectTest(
  "setting a name on a script reads its secrets for the check: a secret of that name refuses a variable",
  () =>
    Effect.gen(function* () {
      const { run, scripts } = world();
      const alpha = yield* scripts.get(SEEDED.alpha);
      const refused = yield* Effect.flip(
        run(
          setScriptEntry(alpha, {
            secret: false,
            name: envName("api_token"),
            value: "x",
          }),
        ),
      );
      expect(refused).toMatchObject({
        _tag: "EnvNameConflict",
        heldAs: "Secret",
      });
      yield* run(
        setScriptEntry(alpha, {
          secret: false,
          name: envName("fresh"),
          value: "x",
        }),
      );
      expect(
        (yield* scripts.get(SEEDED.alpha)).variables.map((one) => one.name),
      ).toContain("FRESH");
    }),
);

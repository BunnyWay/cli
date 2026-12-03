import { describe } from "bun:test";
import { Effect, type Scope } from "effect";
import { effectTest } from "./effect-test.ts";

/** One statement of a port's behaviour, run against a subject built for it alone. */
export type ContractCase<Subject> = (
  subject: Subject,
) => Effect.Effect<void, unknown, Scope.Scope>;

export interface Contract<Subject> {
  readonly port: string;
  readonly cases: Readonly<Record<string, ContractCase<Subject>>>;
}

/**
 * State a port's behaviour once. `Subject` is what a case is handed: the
 * port's service, and whatever the case needs to arrange and observe the
 * world the service acts on.
 */
export const defineContract = <Subject>(
  port: string,
  cases: Readonly<Record<string, ContractCase<Subject>>>,
): Contract<Subject> => ({ port, cases });

export interface ContractRun {
  /** The suite the case is reported under: the port and the implementation. */
  readonly suite: string;
  readonly name: string;
  /** The case against a subject built for it alone. */
  readonly effect: Effect.Effect<void, unknown, Scope.Scope>;
}

/** Every case of a contract against every implementation given, as effects to run. */
export const contractRuns = <Subject>(
  contract: Contract<Subject>,
  implementations: Readonly<
    Record<string, Effect.Effect<Subject, unknown, Scope.Scope>>
  >,
): ReadonlyArray<ContractRun> => {
  const entries = Object.entries(implementations);
  if (entries.length === 0) {
    throw new Error(`${contract.port}: a contract needs an implementation`);
  }
  return entries.flatMap(([implementation, subject]) =>
    Object.entries(contract.cases).map(([name, run]) => ({
      suite: `${contract.port} contract: ${implementation}`,
      name,
      effect: Effect.flatMap(subject, run),
    })),
  );
};

/**
 * Run a contract against every implementation given. Each case gets a
 * subject of its own, so no case sees another's writes, and whatever the
 * subject acquired is released when the case ends.
 */
export const runContract = <Subject>(
  contract: Contract<Subject>,
  implementations: Readonly<
    Record<string, Effect.Effect<Subject, unknown, Scope.Scope>>
  >,
): void => {
  const runs = contractRuns(contract, implementations);
  for (const suite of new Set(runs.map((run) => run.suite))) {
    describe(suite, () => {
      for (const run of runs.filter((entry) => entry.suite === suite)) {
        effectTest(run.name, () => run.effect);
      }
    });
  }
};

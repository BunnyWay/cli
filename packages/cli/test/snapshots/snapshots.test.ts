import { describe, expect, test } from "bun:test";
import { runScenario } from "./harness/run.ts";
import { expectSnapshot, snapshotPaths } from "./harness/snapshot.ts";
import { SCENARIOS } from "./scenarios/index.ts";

describe("scenario table", () => {
  test("ids are unique", () => {
    const ids = SCENARIOS.map((scenario) => scenario.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// A spawned run owns its process, sandbox and fake API, so those run side by
// side. An in-process run changes this process's environment, working
// directory and terminal, so those run one at a time.
describe("snapshots", () => {
  for (const scenario of SCENARIOS) {
    const run = scenario.harness === "spawned" ? test.concurrent : test;
    run(
      `${scenario.harness}: ${scenario.id}`,
      async () => {
        const run = await runScenario(scenario);
        const paths = snapshotPaths(scenario.id);
        expectSnapshot(paths.feature, run.feature);
        expectSnapshot(paths.presentation, run.presentation);
      },
      120_000,
    );
  }
});

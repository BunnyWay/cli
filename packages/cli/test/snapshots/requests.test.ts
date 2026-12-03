import { expect, test } from "bun:test";
import { runScenario } from "./harness/run.ts";
import { SCENARIOS } from "./scenarios/index.ts";

/**
 * What a snapshot cannot hold: how many times a command reads. A feature
 * snapshot keeps reads as a set, so a read sent twice looks like one. Here
 * a scenario is run and its requests are counted in the order they were sent.
 */

const requestsOf = async (id: string): Promise<string[]> => {
  const scenario = SCENARIOS.find((candidate) => candidate.id === id);
  if (scenario === undefined) throw new Error(`no scenario ${id}`);
  const run = await runScenario(scenario);
  return run.fake.log.map((request) => `${request.method} ${request.path}`);
};

test("env remove reads the script once and its secrets once, then deletes", async () => {
  // Before the move the script was read twice: once to select it, once for its entries.
  expect(await requestsOf("env-remove/variable-force")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "DELETE /compute/script/1001/variables/4001",
  ]);
});

test("delete reads the script once, then deletes it", async () => {
  expect(await requestsOf("delete/force")).toEqual([
    "GET /compute/script/1003",
    "DELETE /compute/script/1003",
  ]);
});

test("link by id and env pull each send one read and nothing else", async () => {
  expect(await requestsOf("link/by-id")).toEqual(["GET /compute/script/1001"]);
  expect(await requestsOf("env-pull/by-id")).toEqual([
    "GET /compute/script/1001",
  ]);
});

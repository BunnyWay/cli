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

test("env set reads the script once and its secrets once, then sends one upsert", async () => {
  // Before the move the script was read twice: once to select it, once for the conflict check.
  expect(await requestsOf("env-set/variable")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
  ]);
  expect(await requestsOf("env-set/secret")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/secrets",
  ]);
});

test("env set refused for a name the other kind holds sends no write", async () => {
  expect(await requestsOf("env-set/variable-held-by-secret")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
  ]);
});

test("env push reads the script once and its secrets once, then one upsert per entry, in the file's order", async () => {
  // Before the move the script was read twice here too.
  expect(await requestsOf("env-push/all")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
    "PUT /compute/script/1001/variables",
    "PUT /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
  ]);
});

test("a push with nothing picked, and one whose picker is cancelled, read the script and nothing more", async () => {
  for (const id of [
    "env-push/picked-nothing",
    "env-push/entries-cancelled",
    "env-push/secrets-cancelled",
  ]) {
    expect(await requestsOf(id)).toEqual(["GET /compute/script/1003"]);
  }
});

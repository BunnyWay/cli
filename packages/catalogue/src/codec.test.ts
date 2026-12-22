import { Effect, Exit } from "effect";
import { expect, test } from "vitest";
import { type CommandMeta, findCommand } from "./catalogue.ts";
import { buildInput } from "./operation.ts";

const command = (id: string) => findCommand(id) as CommandMeta;
const build = (id: string, params: Record<string, unknown>, body?: unknown) =>
  Effect.runPromiseExit(buildInput(command(id), { params, body }));
const ok = async (id: string, params: Record<string, unknown>, body?: unknown) => {
  const exit = await build(id, params, body);
  if (Exit.isFailure(exit)) throw new Error(String(exit.cause));
  return exit.value;
};
const failure = async (id: string, params: Record<string, unknown>) => {
  const exit = await build(id, params);
  return Exit.isFailure(exit) ? String(exit.cause) : "succeeded";
};

test("path and query params are split for the client", async () => {
  expect(await ok("dns.zones.list", { page: 2, perPage: 5 })).toEqual({ query: { page: 2, perPage: 5 } });
  expect(await ok("pullzones.get", { id: 7 })).toEqual({ path: { id: 7 } });
});

test("enum names become values, in params and anywhere in the body", async () => {
  const input = await ok("dns.records.add", { zoneId: 1 }, { Type: "CNAME", Name: "www", Value: "x" });
  expect(input.body).toMatchObject({ Type: 2 });
});

test("a missing required param or an unknown enum name is an input error that names the field", async () => {
  expect(await failure("pullzones.get", {})).toMatch(/id: is required/);
  const exit = await build("dns.records.add", { zoneId: 1 }, { Type: "NOPE" });
  expect(Exit.isFailure(exit) ? String(exit.cause) : "succeeded").toMatch(/body\.Type: Expected one of A, AAAA, CNAME/);
  // A number the spec doesn't list yet still goes through: newer API values stay usable.
  expect(await ok("dns.records.add", { zoneId: 1 }, { Type: 99 })).toMatchObject({ body: { Type: 99 } });
});

test("an id that takes a name may arrive as its digits; a name that wasn't looked up is refused", async () => {
  expect(await ok("pullzones.get", { id: "7" })).toEqual({ path: { id: 7 } });
  expect(await failure("pullzones.get", { id: "my-zone" })).toMatch(
    /Expected the pull zone's id, or a name to look up/,
  );
  // A brand without a lookup still takes only a number.
  expect(await failure("dns.records.delete", { zoneId: 1, id: "7" })).not.toBe("succeeded");
});

test("a page-shaped list starts at page 1 when none is given, though the spec requires it", async () => {
  expect(await ok("db.list", {})).toMatchObject({ query: { page: 1 } });
  expect(await ok("db.list", { page: 3 })).toMatchObject({ query: { page: 3 } });
});

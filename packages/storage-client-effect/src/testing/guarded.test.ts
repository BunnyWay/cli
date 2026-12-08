import { describe, expect, test } from "bun:test";
import { HttpClient } from "@effect/platform";
import { Effect, Exit } from "effect";
import { guardedHttp, isLoopback } from "./guarded.ts";

describe("the loopback guard", () => {
  test.each([
    ["http://127.0.0.1:8080/x", true],
    ["http://[::1]:8080/x", true],
    ["http://localhost:8080/x", false],
    ["https://storage.bunnycdn.com/zone/", false],
    ["http://127.0.0.1.example/x", false],
    ["http://fake-api.test/x", false],
    ["not a url", false],
  ])("%s: %p", (url, allowed) => {
    expect(isLoopback(url)).toBe(allowed);
  });

  test("a request to a host that is not loopback fails before anything is sent", async () => {
    // A name that is reserved: nothing resolves it, and the guard refuses before anything would ask.
    const exit = await Effect.runPromiseExit(
      Effect.flatMap(HttpClient.HttpClient, (http) =>
        http.get("http://storage.invalid/zone/"),
      ).pipe(Effect.scoped, Effect.provide(guardedHttp)),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    // The guard's own refusal, naming the host, and not a failure to resolve or connect.
    expect(JSON.stringify(exit)).toContain(
      '"cause":{"host":"storage.invalid"}',
    );
  });
});

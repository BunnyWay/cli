/** bunny.net's container registry over the in-memory `Registry` and `Process` ports. */
import { registryInMemory } from "@bunny.net/catalogue";
import { Effect, Exit, Layer } from "effect";
import { describe, expect, test } from "vitest";
import { type ProcessRequest, processInMemory } from "../kernel/ports/index.ts";
import { listRepositories, listTags, parseImageRef, pushImage, targetRef } from "./index.ts";

const registry = (refuse?: number) =>
  registryInMemory({
    namespace: "ab12",
    repositories: { "ab12/web": ["v2", "v1"], "ab12/team/api": ["latest"] },
    ...(refuse !== undefined ? { refuse } : {}),
  });

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

describe("bunny registry", () => {
  test("list: repositories by the name people push to, without the account id", async () => {
    expect(await Effect.runPromise(listRepositories.pipe(Effect.provide(registry())))).toEqual(["team/api", "web"]);
  });

  test("tags: a repository by its short name; one that isn't there says so", async () => {
    expect(await Effect.runPromise(listTags({ repository: "web" }).pipe(Effect.provide(registry())))).toEqual({
      repository: "web",
      tags: ["v1", "v2"],
    });
    const missing = await Effect.runPromiseExit(listTags({ repository: "nope" }).pipe(Effect.provide(registry())));
    expect(failureOf(missing)).toMatchObject({
      message: "There's no repository nope in bunny.net's container registry",
    });
  });

  test("an account without the registry: a clear 'isn't enabled', from every action", async () => {
    for (const status of [403, 404]) {
      const exit = await Effect.runPromiseExit(listRepositories.pipe(Effect.provide(registry(status))));
      expect(failureOf(exit)).toMatchObject({
        _tag: "RegistryFailed",
        message: expect.stringMatching(/^bunny\.net's container registry isn't enabled on this account/),
        hint: expect.stringMatching(/available to accounts with the registry feature enabled/),
      });
    }
  });

  test("push: tag, log in with the account key on stdin, push; nothing runs without the registry", async () => {
    const ran: ProcessRequest[] = [];
    const ports = (refuse?: number) =>
      Layer.mergeAll(
        registry(refuse),
        processInMemory(() => ({ exitCode: 0 }), ran),
      );
    const pushed = await Effect.runPromise(pushImage({ image: "myapp:dev", tag: "v1" }).pipe(Effect.provide(ports())));
    expect(pushed).toEqual({ reference: "registry.bunny.net/ab12/myapp:v1", repository: "myapp", tag: "v1" });
    expect(ran.map((request) => [request.command, ...request.args].join(" "))).toEqual([
      "docker tag myapp:dev registry.bunny.net/ab12/myapp:v1",
      "docker login registry.bunny.net -u token --password-stdin",
      "docker push registry.bunny.net/ab12/myapp:v1",
    ]);
    expect(ran.map((request) => request.credentials)).toEqual([undefined, "stdin", undefined]);
    ran.length = 0;
    await Effect.runPromiseExit(pushImage({ image: "myapp" }).pipe(Effect.provide(ports(403))));
    expect(ran).toEqual([]);
  });

  test("refs, as the released CLI parses them", () => {
    expect(parseImageRef("ghcr.io/Org/App:1.0@sha256:abc")).toEqual({ name: "org/app", tag: "1.0" });
    expect(parseImageRef("localhost:5000/app")).toEqual({ name: "app", tag: "latest" });
    expect(parseImageRef("app")).toEqual({ name: "app", tag: "latest" });
    expect(targetRef("registry.bunny.net", "ab12", "app:dev", "/team/app/", undefined)).toEqual({
      reference: "registry.bunny.net/ab12/team/app:dev",
      repository: "ab12/team/app",
      display: "team/app",
      tag: "dev",
    });
    expect(targetRef("h", "ab12", "x", "ab12/y", "t").repository).toBe("ab12/y");
  });
});

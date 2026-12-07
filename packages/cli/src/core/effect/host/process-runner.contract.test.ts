import { describe, expect } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  effectTest,
  type ProcessRunnerSubject,
  processRunnerContract,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect, Fiber, type Scope } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import {
  childEnvironment,
  liveProcessRunner,
  WITHHELD_VARIABLES,
} from "./process-runner.ts";

const stub = (directory: string, name: string, script: string): string => {
  const path = join(directory, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
};

const spawned: Effect.Effect<ProcessRunnerSubject, never, Scope.Scope> =
  Effect.map(temporaryDirectory("process-runner"), (directory) => ({
    processes: liveProcessRunner,
    succeeding: [stub(directory, "succeed", "echo ignored\nexit 0")],
    failing: (argument) => [
      stub(directory, "fail", 'echo "refused: $1" >&2\nexit 3'),
      argument,
    ],
    reportingDirectory: [stub(directory, "where", "pwd -P >&2")],
    missing: [join(directory, "no-such-executable")],
    directory,
  }));

runContract(processRunnerContract, { "Bun.spawn": spawned });

describe("liveProcessRunner", () => {
  effectTest(
    "a child sees the caller's environment without the CLI's credentials",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory("process-environment");
        const saved = { ...process.env };
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const name of [...WITHHELD_VARIABLES, "KEPT_FOR_THE_CHILD"]) {
              if (saved[name] === undefined) delete process.env[name];
              else process.env[name] = saved[name];
            }
          }),
        );
        for (const name of WITHHELD_VARIABLES) {
          process.env[name] = `canary-${name.toLowerCase()}`;
        }
        process.env.KEPT_FOR_THE_CHILD = "an-npm-token-or-a-proxy";
        const result = yield* liveProcessRunner.run([
          stub(directory, "environment", "env >&2"),
        ]);
        // Names and yes-or-no only: a failure here must not print the environment of whoever runs the tests.
        const names = result.stderr
          .split("\n")
          .map((line) => line.slice(0, Math.max(line.indexOf("="), 0)));
        expect(names.includes("KEPT_FOR_THE_CHILD")).toBe(true);
        expect(names.includes("PATH")).toBe(true);
        expect(
          names.filter((name) =>
            WITHHELD_VARIABLES.includes(name.toUpperCase()),
          ),
        ).toEqual([]);
        expect(result.stderr.includes("canary-")).toBe(false);
        expect(
          result.stderr.includes("KEPT_FOR_THE_CHILD=an-npm-token-or-a-proxy"),
        ).toBe(true);
      }),
  );

  effectTest(
    "a child still running when its fiber is interrupted is killed",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory("process-interrupt");
        const pidFile = join(directory, "pid");
        const fiber = yield* Effect.fork(
          liveProcessRunner.run([
            stub(directory, "wait", `echo $$ > "${pidFile}"\nexec sleep 30`),
          ]),
        );
        yield* Effect.promise(async () => {
          while (
            !existsSync(pidFile) ||
            readFileSync(pidFile, "utf-8") === ""
          ) {
            await Bun.sleep(5);
          }
        });
        const pid = Number(readFileSync(pidFile, "utf-8"));
        expect(() => process.kill(pid, 0)).not.toThrow();
        yield* Fiber.interrupt(fiber);
        expect(() => process.kill(pid, 0)).toThrow();
      }),
  );
});

describe("liveProcessRunner, as a process", () => {
  effectTest(
    "what a child writes to stdout does not reach the host's stdout",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory("process-stdout");
        const noisy = stub(
          directory,
          "noisy",
          "echo on-stdout\necho on-stderr >&2",
        );
        const host = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "../testing/run-process.ts"),
            noisy,
          ],
          { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
        );
        const [exitCode, stdout, stderr] = yield* Effect.promise(() =>
          Promise.all([
            host.exited,
            new Response(host.stdout).text(),
            new Response(host.stderr).text(),
          ]),
        );
        expect(exitCode).toBe(0);
        expect(stdout).toBe("");
        expect(JSON.parse(stderr)).toEqual({
          exitCode: 0,
          stderr: "on-stderr\n",
        });
      }),
  );
});

describe("childEnvironment", () => {
  effectTest(
    "drops the withheld names and undefined values, and keeps the rest",
    () =>
      Effect.sync(() => {
        expect(
          childEnvironment({
            BUNNYNET_API_KEY: "k",
            BUNNYNET_API_URL: "u",
            BUNNY_API_KEY: "k2",
            BUNNYNET_STORAGE_URL: "http://127.0.0.1:1",
            HTTPS_PROXY: "http://proxy.test",
            UNSET: undefined,
          }),
        ).toEqual({ HTTPS_PROXY: "http://proxy.test" });
        // Windows reads a variable's name without regard to case.
        expect(
          childEnvironment({
            bunnynet_api_key: "k",
            Bunny_Api_Key: "k",
            bunnynet_storage_url: "http://127.0.0.1:1",
            Path: "p",
          }),
        ).toEqual({ Path: "p" });
      }),
  );
});

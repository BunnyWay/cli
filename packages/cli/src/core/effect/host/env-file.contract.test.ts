import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serialiseEnvEntries } from "@bunny.net/effect-kit";
import {
  type EnvFileSubject,
  envFileContract,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect, type Scope } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { liveEnvFile } from "./env-file.ts";

/** The working directory is the process's, so it is moved for the case and put back after. */
const inDirectory = (directory: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.cwd();
      process.chdir(directory);
      return previous;
    }),
    (previous) => Effect.sync(() => process.chdir(previous)),
  );

const onDisk: Effect.Effect<EnvFileSubject, never, Scope.Scope> = Effect.gen(
  function* () {
    const root = yield* temporaryDirectory("env-file");
    const nested = join(root, "packages", "app");
    mkdirSync(nested, { recursive: true });
    yield* inDirectory(nested);
    const write = (path: string, text: string) =>
      Effect.sync(() => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      });
    return {
      envFiles: liveEnvFile(),
      root,
      nested,
      join,
      // Planted with the kit's own serialiser, so every read in the contract is also a round trip.
      plant: (path, entries) => write(path, serialiseEnvEntries(entries)),
      plantUnterminated: (path, key) =>
        write(path, `FIRST=1\n${key}="never closed\nLAST=2\n`),
    };
  },
);

runContract(envFileContract, { "on disk": onDisk });

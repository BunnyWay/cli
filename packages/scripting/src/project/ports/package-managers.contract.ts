import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { PackageManager } from "../domain/scaffold.ts";
import type { PackageManagersService } from "./package-managers.ts";

/** What a `PackageManagers` contract case is handed. */
export interface PackageManagersSubject {
  /** The service on a machine where exactly these are installed. */
  readonly managers: (
    installed: ReadonlyArray<PackageManager>,
  ) => PackageManagersService;
  /** A directory that exists and holds no lockfile. */
  readonly directory: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  readonly plantFile: (path: string, content: string) => Effect.Effect<void>;
}

/**
 * Which manager is chosen among several installed is each adapter's rule,
 * held by its own test: the contract says only what any choice must be.
 */
export const packageManagersContract = defineContract<PackageManagersSubject>(
  "PackageManagers",
  {
    "with no package manager installed there is none to choose": (s) =>
      Effect.gen(function* () {
        expect(yield* s.managers([]).choose(s.directory)).toEqual(
          Option.none(),
        );
      }),

    "the one installed is chosen, and no lockfile is named when the directory has none":
      (s) =>
        Effect.gen(function* () {
          for (const only of ["bun", "pnpm", "yarn", "npm"] as const) {
            expect(yield* s.managers([only]).choose(s.directory)).toEqual(
              Option.some({ manager: only, lockfile: Option.none() }),
            );
          }
        }),

    "a lockfile whose manager is the only one installed chooses it, and is not named as another's":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.directory, "pnpm-lock.yaml"), "");
          expect(yield* s.managers(["pnpm"]).choose(s.directory)).toEqual(
            Option.some({ manager: "pnpm", lockfile: Option.none() }),
          );
        }),

    "whatever is chosen among several, the lockfile's manager is named exactly when it is another than the one chosen":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.directory, "pnpm-lock.yaml"), "");
          const chosen = Option.getOrThrow(
            yield* s.managers(["npm", "pnpm", "bun"]).choose(s.directory),
          );
          expect(["npm", "pnpm", "bun"]).toContain(chosen.manager);
          expect(chosen.lockfile).toEqual(
            chosen.manager === "pnpm" ? Option.none() : Option.some("pnpm"),
          );
        }),

    "a lockfile whose manager is not installed is named beside the one chosen":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.directory, "yarn.lock"), "");
          expect(yield* s.managers(["npm"]).choose(s.directory)).toEqual(
            Option.some({ manager: "npm", lockfile: Option.some("yarn") }),
          );
        }),
  },
);

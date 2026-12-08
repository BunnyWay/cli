import { describe, expect } from "bun:test";
import { ProjectConfig } from "@bunny.net/effect-kit";
import { effectTest, memoryProjectConfig } from "@bunny.net/effect-kit/testing";
import {
  ReleaseId,
  ReleaseRepository,
  ReleaseSearchIncomplete,
} from "@bunny.net/scripting";
import {
  memoryScripting,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Layer, Option } from "effect";
import { findRelease, releaseErrors } from "./publish.ts";

/** The release `deployments publish` looks for, and the remedies of its two failures, for a run given its configuration file. */

const SHOWN = "apps/my api/x.jsonc";

/** The run given `/work/apps/my api/x.jsonc`, or nothing, from `/work`. */
const configured = (config?: string) =>
  Layer.succeed(
    ProjectConfig,
    memoryProjectConfig(new Map([[`/work/${SHOWN}`, { text: "{}" }]]), {
      cwd: "/work",
      ...(config === undefined ? {} : { config }),
    }),
  );

describe("findRelease", () => {
  effectTest(
    "bound: a release that is not there: the remedy lists the deployments with --config; unbound, as ever",
    () =>
      Effect.gen(function* () {
        const missing = (config?: string) =>
          Effect.flip(findRelease(SEEDED.alpha, 999999)).pipe(
            Effect.provide(
              Layer.merge(memoryScripting(seededAccount()), configured(config)),
            ),
          );
        const bound = yield* missing(`/work/${SHOWN}`);
        expect(bound).toMatchObject({
          _tag: "ReleaseNotFound",
          config: Option.some(SHOWN),
        });
        expect(
          bound._tag === "ReleaseNotFound" &&
            releaseErrors.ReleaseNotFound(bound),
        ).toEqual({
          message: `Release 999999 not found for script ${SEEDED.alpha}.`,
          hint: "Run `bunny scripts deployments list --config 'apps/my api/x.jsonc'` to see available releases.",
        });
        const unbound = yield* missing();
        expect(
          unbound._tag === "ReleaseNotFound" &&
            releaseErrors.ReleaseNotFound(unbound).hint,
        ).toBe(
          "Run `bunny scripts deployments list` to see available releases.",
        );
      }),
  );

  effectTest(
    "bound: a search that stopped early: the remedy lists the deployments with --config",
    () =>
      Effect.gen(function* () {
        const release = ReleaseId.make(3001);
        const repository = Layer.succeed(ReleaseRepository, {
          list: () => Effect.die("list was not expected"),
          find: (script) =>
            Effect.fail(
              new ReleaseSearchIncomplete({ script, release, searched: 500 }),
            ),
          publishLatest: () => Effect.die("publishLatest was not expected"),
          publish: () => Effect.die("publish was not expected"),
        });
        const failure = yield* Effect.flip(
          findRelease(SEEDED.alpha, 3001),
        ).pipe(
          Effect.provide(Layer.merge(repository, configured(`/work/${SHOWN}`))),
        );
        expect(
          failure._tag === "ReleaseSearchIncomplete" &&
            releaseErrors.ReleaseSearchIncomplete(failure),
        ).toEqual({
          message: `Release 3001 was not found among the first 500 deployments of script ${SEEDED.alpha}, and the API says there are more.`,
          hint: "Check the release ID with `bunny scripts deployments list --limit <n> --config 'apps/my api/x.jsonc'`.",
        });
      }),
  );
});

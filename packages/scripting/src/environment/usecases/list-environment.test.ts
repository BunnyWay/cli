import { expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { ScriptId } from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryScripting } from "../../testing/memory/layer.ts";
import { listEnvironment } from "./list-environment.ts";

const names = (entries: ReadonlyArray<{ _tag: string; name: string }>) =>
  entries.map((entry) => `${entry._tag} ${entry.name}`);

effectTest("a script's variables and its secrets, as one list by name", () =>
  Effect.gen(function* () {
    const scripts = yield* ScriptRepository;
    const alpha = yield* scripts.get(SEEDED.alpha);
    expect(names(yield* listEnvironment(alpha))).toEqual([
      "Secret API_TOKEN",
      "Variable GREETING",
      "Variable Mixed_Case",
      "Variable REGION",
    ]);
  }).pipe(Effect.provide(memoryScripting(seededAccount()))),
);

effectTest("a script with nothing set has an empty environment", () =>
  Effect.gen(function* () {
    const scripts = yield* ScriptRepository;
    const gamma = yield* scripts.get(SEEDED.gamma);
    expect(yield* listEnvironment(gamma)).toEqual([]);
  }).pipe(Effect.provide(memoryScripting(seededAccount()))),
);

effectTest(
  "a script that is gone by the time its secrets are read is ScriptNotFound",
  () =>
    Effect.gen(function* () {
      const gone = ScriptId.make(4242);
      const failure = yield* Effect.flip(
        listEnvironment({
          id: gone,
          variables: [],
        }),
      );
      expect(failure._tag).toBe("ScriptNotFound");
      expect(failure).toMatchObject({ id: gone });
    }).pipe(Effect.provide(memoryScripting(seededAccount()))),
);

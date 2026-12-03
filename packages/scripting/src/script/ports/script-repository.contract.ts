import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import type { Script, ScriptId, ScriptSummary } from "../domain/script.ts";
import type { ScriptRepositoryService } from "./script-repository.ts";

/** What a `ScriptRepository` contract case is handed. */
export interface ScriptRepositorySubject {
  readonly repository: ScriptRepositoryService;
  /** Every script the account holds, as the model reads it: at least one of each kind, one with variables. */
  readonly held: ReadonlyArray<Script>;
  /** An id no script has. */
  readonly missing: ScriptId;
}

export const scriptRepositoryContract = defineContract<ScriptRepositorySubject>(
  "ScriptRepository",
  {
    "get returns a script of any kind, with its variables as stored": (s) =>
      Effect.gen(function* () {
        expect(new Set(s.held.map((script) => script.kind))).toEqual(
          new Set(["standalone", "middleware", "dns"]),
        );
        expect(s.held.some((script) => script.variables.length > 1)).toBe(true);
        for (const script of s.held) {
          expect(yield* s.repository.get(script.id)).toEqual(script);
        }
      }),

    "get fails with ScriptNotFound, naming the id, when no script has it": (
      s,
    ) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(s.repository.get(s.missing));
        expect(failure._tag).toBe("ScriptNotFound");
        expect(failure).toMatchObject({ id: s.missing });
      }),

    "list holds the standalone and middleware scripts, and no DNS script": (
      s,
    ) =>
      Effect.gen(function* () {
        const listed = yield* s.repository.list;
        expect(new Set(listed.map((script) => script.id))).toEqual(
          new Set(
            s.held
              .filter((script) => script.kind !== "dns")
              .map((script) => script.id),
          ),
        );
      }),

    "list is in order of name": (s) =>
      Effect.gen(function* () {
        const names = (yield* s.repository.list).map((script) => script.name);
        expect(names.length).toBeGreaterThan(2);
        // The subject's account must tell the orders apart, or this case holds of any adapter.
        const asHeld = s.held
          .filter((script) => script.kind !== "dns")
          .map((script) => script.name);
        expect(asHeld).not.toEqual(
          [...asHeld].sort((a, b) => a.localeCompare(b)),
        );
        expect([...asHeld].sort()).not.toEqual(
          [...asHeld].sort((a, b) => a.localeCompare(b)),
        );
        expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
      }),

    "a listed script is the script get returns, less its variables": (s) =>
      Effect.gen(function* () {
        for (const summary of yield* s.repository.list) {
          const { variables: _variables, ...rest } = yield* s.repository.get(
            summary.id,
          );
          expect<ScriptSummary>(summary).toEqual(rest);
        }
      }),
  },
);

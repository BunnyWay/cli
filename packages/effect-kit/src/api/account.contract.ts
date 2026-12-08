import { expect } from "bun:test";
import { Effect, type Scope } from "effect";
import { defineContract } from "../testing/contract.ts";
import type { AccountService } from "./account.ts";

/**
 * What an `Account` contract case is handed: a way to have the service of
 * an account whose answer states a given id, and the service of a run
 * with no key. Each is built for the case alone.
 */
export interface AccountSubject {
  /** `Account` for an account whose answer states `accountId`: a text, `null`, or the field left out. */
  readonly answering: (
    accountId: string | null | undefined,
  ) => Effect.Effect<AccountService, never, Scope.Scope>;
  /** `Account` in a run with no credential. */
  readonly loggedOut: Effect.Effect<AccountService, never, Scope.Scope>;
}

export const accountContract = defineContract<AccountSubject>("Account", {
  "an id is answered as it is": (s) =>
    Effect.gen(function* () {
      // Invented ids: nothing is known of the form, so nothing is assumed of it.
      for (const stated of [
        "account-7f3a91",
        "0",
        " Padded And Mixed ",
        "compte-é-✓",
      ]) {
        const account = yield* s.answering(stated);
        const id: string = yield* account.id;
        expect(id).toBe(stated);
      }
    }),

  "an id that is null, left out or empty is AccountIdMissing": (s) =>
    Effect.gen(function* () {
      for (const stated of [null, undefined, ""]) {
        const account = yield* s.answering(stated);
        const failure = yield* Effect.flip(account.id);
        expect(failure._tag).toBe("AccountIdMissing");
      }
    }),

  "with no key the failure is NotLoggedIn": (s) =>
    Effect.gen(function* () {
      const account = yield* s.loggedOut;
      const failure = yield* Effect.flip(account.id);
      expect(failure._tag).toBe("NotLoggedIn");
    }),
});

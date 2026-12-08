import { Effect, Option } from "effect";
import {
  AccountIdMissing,
  type AccountService,
  accountIdFrom,
} from "../api/account.ts";
import type { RemoteFailure } from "../api/failures.ts";

/**
 * `Account` for an account whose answer states `answered` as its id, with
 * no request sent. The answer is read by the same rule as the live
 * layer's (`accountIdFrom`): a text that is not empty is the id as it is,
 * and `null`, nothing at all or an empty text is `AccountIdMissing`.
 */
export const fixedAccount = (
  answered: string | null | undefined,
): AccountService => ({
  id: Option.match(accountIdFrom(answered), {
    onNone: () => Effect.fail(new AccountIdMissing()),
    onSome: (id) => Effect.succeed(id),
  }),
});

/** `Account` whose id cannot be had: every use fails with `failure`. For a run with no credential, or an API that refuses. */
export const failingAccount = (
  failure: RemoteFailure | AccountIdMissing,
): AccountService => ({ id: Effect.fail(failure) });

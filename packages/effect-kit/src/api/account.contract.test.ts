import { Context, Effect, Layer, Redacted, type Scope } from "effect";
import { failingAccount, fixedAccount } from "../testing/account.ts";
import { runContract } from "../testing/contract.ts";
import { fakeApi } from "../testing/fake-api.ts";
import type { ApiAccess } from "./access.ts";
import { type AccountSubject, accountContract } from "./account.contract.ts";
import { Account, type AccountService, accountLayer } from "./account.ts";
import { type CredentialFailure, NotLoggedIn } from "./failures.ts";

/** The key the listener accepts. Invented. */
const KEY = "account-contract-key-not-a-real-one";

/**
 * The live layer over a listener of this test's own on 127.0.0.1, which
 * answers `GET /user` to the key above as an account with `accountId`,
 * among fields the layer does not read. `access` is handed the listener's
 * address: no request of this file has another to go to.
 */
const over = (
  accountId: string | null | undefined,
  access: (baseUrl: string) => Effect.Effect<ApiAccess, CredentialFailure>,
): Effect.Effect<AccountService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const mount = yield* fakeApi((request) => {
      if (request.headers.get("AccessKey") !== KEY) {
        return Response.json({ Message: "refused" }, { status: 401 });
      }
      if (
        request.method !== "GET" ||
        new URL(request.url).pathname !== "/user"
      ) {
        return new Response(null, { status: 404 });
      }
      return Response.json({
        Id: "user-1",
        // `undefined` is left out of the JSON, which is the field left out.
        AccountId: accountId,
        Email: "someone@example.com",
      });
    }).served;
    const services = yield* Layer.build(
      Layer.provide(accountLayer(access(mount.baseUrl)), mount.http),
    );
    return Context.get(services, Account);
  });

const live: AccountSubject = {
  answering: (accountId) =>
    over(accountId, (baseUrl) =>
      Effect.succeed({ credential: Redacted.make(KEY), baseUrl }),
    ),
  loggedOut: over("account-7f3a91", () => Effect.fail(new NotLoggedIn())),
};

const fixed: AccountSubject = {
  answering: (accountId) => Effect.succeed(fixedAccount(accountId)),
  loggedOut: Effect.succeed(failingAccount(new NotLoggedIn())),
};

runContract(accountContract, {
  "the test implementation": Effect.succeed(fixed),
  "the live layer over a listener": Effect.succeed(live),
});

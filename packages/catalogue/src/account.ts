/**
 * The port to who the key belongs to: the account's id, beside `Api`,
 * `Files` and `Registry`.
 *
 * Why a port, and not a command: the id comes from `GET /user`, which the
 * pinned core spec doesn't describe, so no generated command reads it. It's
 * sent with the run's credential like `bunny api` sends a request. A use case
 * that names something after the account (an Edge Script's assets zone,
 * `sz-<hash of the account id>-<script>`, as the released CLI names it) reads
 * it here, once per run.
 *
 * - `accountLive`: over the run's transport and credential.
 * - `accountInMemory`: a fixed id, for tests.
 */
import { BunnyCredentials } from "@bunny.net/api-client-effect-v4-runtime";
import { Context, Data, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import type { ApiFailure } from "./failures.ts";
import { ClientSettings } from "./operation.ts";
import { sendRaw } from "./raw.ts";

/** The API answered `GET /user` without an account id. */
export class AccountUnknown extends Data.TaggedError("AccountUnknown")<{
  readonly reason: string;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export type AccountError = AccountUnknown | ApiFailure;

export interface AccountService {
  /** The account's id, exactly as `GET /user` says it (`AccountId`). */
  readonly id: Effect.Effect<string, AccountError>;
}

export class Account extends Context.Service<Account, AccountService>()("@bunny.net/catalogue/Account") {}

/** The account over the run's transport and credential, read once. */
export const accountLive: Layer.Layer<Account, never, HttpClient.HttpClient | BunnyCredentials> = Layer.effect(
  Account,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const credentials = yield* BunnyCredentials;
    const settings = yield* Effect.serviceOption(ClientSettings);
    const id = yield* sendRaw({ method: "GET", path: "/user" }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(BunnyCredentials, credentials),
      (effect) => (Option.isSome(settings) ? Effect.provideService(effect, ClientSettings, settings.value) : effect),
      Effect.flatMap(({ body }) => {
        const account = (body as { readonly AccountId?: unknown } | undefined)?.AccountId;
        return typeof account === "string" && account !== ""
          ? Effect.succeed(account)
          : Effect.fail(
              new AccountUnknown({
                reason: "The API didn't say which account the key is for",
                hint: "Check the key with `bunny whoami`.",
              }),
            );
      }),
      Effect.cached,
    );

    return { id };
  }),
);

/** A fixed account, for tests. */
export const accountInMemory = (id = "account") => Layer.succeed(Account, { id: Effect.succeed(id) });

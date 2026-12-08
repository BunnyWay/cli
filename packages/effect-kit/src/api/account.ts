import {
  type BunnyClientError,
  BunnyCredentials,
  type ClientContext,
  type ClientOptions,
  executeOperation,
  type OperationDescriptor,
  type ResponseSpec,
  type ResponseUnion,
} from "@bunny.net/api-client-effect-runtime";
import { HttpClient } from "@effect/platform";
import { Brand, Context, Data, Effect, Layer, Option, Schema } from "effect";
import type { ApiAccess } from "./access.ts";
import { apiClient, type ClientFactory } from "./client.ts";
import type { CredentialFailure, RemoteFailure } from "./failures.ts";
import { withApiFailures } from "./mapper.ts";
import { settledOnce } from "./settled-once.ts";
import { untracedBodies } from "./transport.ts";
import { withoutAnswerBodies } from "./without-answer-bodies.ts";

/**
 * The id of the account a key belongs to, as the API states it. Opaque:
 * its form is not known, so nothing is read into it, and the only thing
 * held of it is that it is not empty.
 */
export type AccountId = string & Brand.Brand<"AccountId">;
const AccountId = Brand.nominal<AccountId>();

/**
 * The account id an answer states, or none: a field left out, a `null` and
 * an empty text are each an answer with no id. The one rule of what an
 * account id is, used by the live layer and by the test implementation
 * alike. The text is kept as it is: nothing is trimmed or folded.
 */
export const accountIdFrom = (
  answered: string | null | undefined,
): Option.Option<AccountId> =>
  answered === undefined || answered === null || answered === ""
    ? Option.none()
    : Option.some(AccountId(answered));

/** The API answered who the key belongs to, and the answer names no account: `AccountId` is left out, `null` or empty. */
export class AccountIdMissing extends Data.TaggedError("AccountIdMissing") {}

export interface AccountService {
  /**
   * The account's id. Asked of the API when it is first run, and its
   * success or its failure is kept for every use after that: one request
   * per run at most, and none in a run that never asks.
   *
   * It fails with the failures of any call (no credential, or the API's),
   * and with `AccountIdMissing` when the answer names no account.
   */
  readonly id: Effect.Effect<AccountId, RemoteFailure | AccountIdMissing>;
}

/** The account the run's key belongs to. */
export class Account extends Context.Tag("@bunny.net/effect-kit/Account")<
  Account,
  AccountService
>() {}

/**
 * What is read of the answer to `GET /user`: the account id, and nothing
 * else. The answer also holds a name, an email address and roles; they
 * are not in this schema, so they are not decoded and no value of them
 * is kept.
 */
const UserBody = Schema.Struct({
  AccountId: Schema.optional(Schema.NullOr(Schema.String)),
});

type AnyOperation = OperationDescriptor<ResponseSpec, ResponseSpec | undefined>;

/**
 * `GET /user`, declared by hand: the API's specification does not have the
 * route, so no generated client has the operation. It is what `whoami`
 * reads, and the old client declares it by hand too
 * (`packages/openapi-client/src/core-client.ts`): a 200 with JSON, and no
 * other status. So none is declared here either, and any other status is
 * read as the kit reads an undeclared one: an error status is a refusal
 * with the API's message, another success status is drift.
 *
 * It names no host: the base URL is always the one `apiClient` hands over,
 * and without one the runtime refuses to build the request.
 *
 * The key travels as every generated operation of the core API sends it,
 * in the `AccessKey` header. The scheme is the plain value the generated
 * core client has under `securitySchemes.AccessKey`, written out because
 * the kit does not depend on that package.
 */
const readUserOperation = {
  name: "getUser",
  method: "GET",
  path: "/user",
  security: {
    type: "apiKey",
    description: "API Access Key authorization header",
    name: "AccessKey",
    in: "header",
  },
  success: { "200": { schema: UserBody, kind: "json" } },
} as const satisfies AnyOperation;

/** The operation's name, as a failure reports it. */
export const READ_USER = readUserOperation.name;

export interface UserApiService {
  /** The operation itself, with nothing around it: no failure mapped, its bodies traced. */
  readonly readUser: Effect.Effect<
    ResponseUnion<(typeof readUserOperation)["success"]>,
    BunnyClientError
  >;
}

/**
 * Builds the one operation for one host, the way a generated client does.
 * Exported for `account.test.ts`, which sends the bare operation as the
 * control of its canary; the `api` entry does not export it.
 */
export const UserApi: ClientFactory<UserApiService> = {
  make: (options: ClientOptions = {}) =>
    Effect.gen(function* () {
      const context: ClientContext = {
        http: yield* HttpClient.HttpClient,
        credentials: yield* BunnyCredentials,
        options,
      };
      return {
        // The operation takes no input: no path parameter, no query, no body.
        readUser: executeOperation<
          (typeof readUserOperation)["success"],
          undefined
        >(context, readUserOperation, undefined),
      };
    }),
};

/**
 * `Account` over the API: `GET /user`, through the same `apiClient`, and
 * so over the same transport and with the same credential and host, as
 * every other call. `access` is not run and nothing is sent until `id` is
 * first run; its result is then kept (`settledOnce`), a failure included.
 *
 * **The answer holds a name and an email address.** Redaction by name
 * does not cover those, so the request is made under `untracedBodies`
 * (`--verbose` shows its two lines and no body), and its failures go
 * through `withoutAnswerBodies` last (no failure holds the body or quotes
 * it).
 */
export const accountLayer = <R>(
  access: Effect.Effect<ApiAccess, CredentialFailure, R>,
): Layer.Layer<Account, never, R | HttpClient.HttpClient> =>
  Layer.effect(
    Account,
    Effect.gen(function* () {
      const client = yield* apiClient(UserApi, access);
      const id: AccountService["id"] = yield* settledOnce(
        withoutAnswerBodies(
          Effect.gen(function* () {
            const api = yield* client;
            const answer = yield* untracedBodies(withApiFailures(api.readUser));
            return yield* Option.match(accountIdFrom(answer.value.AccountId), {
              onNone: () => Effect.fail(new AccountIdMissing()),
              onSome: (found) => Effect.succeed(found),
            });
          }),
        ),
      );
      return { id };
    }),
  );

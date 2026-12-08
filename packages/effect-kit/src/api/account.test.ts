import { describe, expect, test } from "bun:test";
import { Context, Effect, Layer, Option, Redacted, type Scope } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import { fakeApi } from "../testing/fake-api.ts";
import {
  Account,
  type AccountService,
  accountIdFrom,
  accountLayer,
  READ_USER,
  UserApi,
  type UserApiService,
} from "./account.ts";
import { apiClient } from "./client.ts";
import { describeCause } from "./describe.ts";
import { NotLoggedIn } from "./failures.ts";
import { withApiFailures } from "./mapper.ts";
import type { TraceEvent } from "./transport.ts";

/**
 * The live `Account`, over a handler of this file's own on the kit's two
 * mounts: called directly, and behind a listener on 127.0.0.1. What the
 * service promises is in its contract; here is what is the live layer's
 * alone: the request it sends, when it sends it, and that nothing of the
 * answer is in a trace or in a failure.
 */

/** The key every request of this file is sent with. Invented. */
const KEY = "account-test-key-not-a-real-one";

const MOUNTS = ["in memory", "over a loopback socket"] as const;
type Mount = (typeof MOUNTS)[number];

/** One request as the handler received it, whole. */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  /** The names of every header, sorted. */
  readonly headers: ReadonlyArray<string>;
  readonly accessKey: string | null;
  readonly body: string;
}

interface Scenario {
  readonly account: AccountService;
  /** The operation over the same mount with nothing around it: no `untracedBodies`, no failure mapped. For a control. */
  readonly bare: Effect.Effect<UserApiService>;
  readonly seen: ReadonlyArray<Seen>;
  /** Every event the transport traced, in order. */
  readonly events: ReadonlyArray<TraceEvent>;
  readonly baseUrl: string;
  /** How many times the layer's `access` was run. */
  readonly asked: () => number;
}

/** The live layer over a handler that answers every request with `reply`, on a transport that reports every exchange. */
const scenario = (
  mount: Mount,
  reply: () => Response,
): Effect.Effect<Scenario, never, Scope.Scope> =>
  Effect.gen(function* () {
    const seen: Seen[] = [];
    const events: TraceEvent[] = [];
    const api = fakeApi(
      async (request) => {
        const url = new URL(request.url);
        seen.push({
          method: request.method,
          path: url.pathname,
          query: url.search,
          headers: [...request.headers.keys()].sort(),
          accessKey: request.headers.get("AccessKey"),
          body: await request.text(),
        });
        return reply();
      },
      { trace: (event) => events.push(event) },
    );
    const mounted = yield* mount === "in memory" ? api.inMemory : api.served;
    const reached = {
      credential: Redacted.make(KEY),
      baseUrl: mounted.baseUrl,
    };
    let asked = 0;
    const services = yield* Layer.build(
      Layer.provide(
        accountLayer(
          Effect.sync(() => {
            asked += 1;
            return reached;
          }),
        ),
        mounted.http,
      ),
    );
    const bare = yield* Effect.provide(
      apiClient(UserApi, Effect.succeed(reached)),
      mounted.http,
    );
    return {
      account: Context.get(services, Account),
      bare,
      seen,
      events,
      baseUrl: mounted.baseUrl,
      asked: () => asked,
    };
  });

const answering = (body: unknown, status = 200) =>
  Response.json(body, { status });

const ID = "account-7f3a91";

for (const mount of MOUNTS) {
  describe(`the request, ${mount}`, () => {
    effectTest(
      "is one GET of /user with the key in the AccessKey header, no query and no body",
      () =>
        Effect.gen(function* () {
          const { account, seen } = yield* scenario(mount, () =>
            answering({ AccountId: ID }),
          );
          expect<string>(yield* account.id).toBe(ID);
          expect(
            seen.map(({ method, path, query, accessKey, body }) => ({
              method,
              path,
              query,
              accessKey,
              body,
            })),
          ).toEqual([
            {
              method: "GET",
              path: "/user",
              query: "",
              accessKey: KEY,
              body: "",
            },
          ]);
          // No header says a body is coming, on either mount.
          expect(
            seen[0]?.headers.filter((name) =>
              ["content-type", "content-length", "transfer-encoding"].includes(
                name,
              ),
            ),
          ).toEqual([]);
          if (mount === "in memory") {
            // The handler called directly sees the headers the client set and no other: the key and the user agent.
            expect(seen[0]?.headers).toEqual(["accesskey", "user-agent"]);
          }
        }),
    );

    effectTest(
      "nothing is sent, and the credential is not asked for, until id is run",
      () =>
        Effect.gen(function* () {
          const { account, seen, asked } = yield* scenario(mount, () =>
            answering({ AccountId: ID }),
          );
          expect([seen.length, asked()]).toEqual([0, 0]);
          yield* account.id;
          expect([seen.length, asked()]).toEqual([1, 1]);
        }),
    );

    effectTest(
      "the id is asked once for two uses, one after the other or together",
      () =>
        Effect.gen(function* () {
          const { account, seen, asked } = yield* scenario(mount, () =>
            answering({ AccountId: ID }),
          );
          const together = yield* Effect.all([account.id, account.id], {
            concurrency: "unbounded",
          });
          const after = yield* account.id;
          expect<ReadonlyArray<string>>([...together, after]).toEqual([
            ID,
            ID,
            ID,
          ]);
          expect([seen.length, asked()]).toEqual([1, 1]);
        }),
    );

    effectTest(
      "a key the API refuses is its 401, with its sentence, under the operation's name; the failure is kept and not asked for again",
      () =>
        Effect.gen(function* () {
          const { account, seen } = yield* scenario(mount, () =>
            answering(
              { Message: "Authorization has been denied for this request." },
              401,
            ),
          );
          const failure = yield* Effect.flip(account.id);
          expect(failure).toMatchObject({
            _tag: "ApiRejected",
            status: 401,
            operation: READ_USER,
            message: "Authorization has been denied for this request.",
          });
          expect(yield* Effect.flip(account.id)).toBe(failure);
          expect(seen).toHaveLength(1);
        }),
    );

    effectTest("a 500 with no body is a refusal of status 500", () =>
      Effect.gen(function* () {
        const { account } = yield* scenario(
          mount,
          () => new Response(null, { status: 500 }),
        );
        expect(yield* Effect.flip(account.id)).toMatchObject({
          _tag: "ApiRejected",
          status: 500,
          operation: READ_USER,
        });
      }),
    );

    effectTest(
      "what --verbose is told: the request line, the status line, and `body-not-shown`",
      () =>
        Effect.gen(function* () {
          const { account, events, baseUrl } = yield* scenario(mount, () =>
            answering({ AccountId: ID, Email: "someone@example.com" }),
          );
          yield* account.id;
          expect(events).toEqual([
            { kind: "request", method: "GET", url: `${baseUrl}/user` },
            // The status text is the mount's: a socket says `OK`, the handler called directly says nothing.
            expect.objectContaining({ kind: "response", status: 200 }),
            { kind: "body-not-shown", side: "response" },
          ]);
        }),
    );
  });
}

describe("without a credential", () => {
  effectTest("id fails with NotLoggedIn and no request is sent", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const mounted = yield* fakeApi((request) => {
        seen.push(request.url);
        return answering({ AccountId: ID });
      }).inMemory;
      const services = yield* Layer.build(
        Layer.provide(
          accountLayer(Effect.fail(new NotLoggedIn())),
          mounted.http,
        ),
      );
      const failure = yield* Effect.flip(Context.get(services, Account).id);
      expect(failure).toEqual(new NotLoggedIn());
      expect(seen).toEqual([]);
    }),
  );
});

// ---------------------------------------------------------------------------
// The canary
// ---------------------------------------------------------------------------

/**
 * **Nothing of the answer to `GET /user` is in a trace or in a failure.**
 * The answer says who the key belongs to: a name, an email address, roles.
 *
 * The marked fields are every field the old client's hand-written type of
 * the answer has (`packages/openapi-client/src/core-client.ts`, which the
 * kit does not import: the list is a literal). `AccountId` is marked too
 * in the rows that fail: a failure holds no id either.
 *
 * Each failure is searched where a failure can be read in this package:
 * as the kit describes it without strictness (`describeCause`, which is
 * what `--verbose` prints), as `Bun.inspect` shows it, as JSON, and in
 * every event of a traced transport. The search as a command prints it
 * belongs to the command that first asks for the id.
 */
const MARKED = ["Id", "Email", "FirstName", "LastName"] as const;

/** The word every canary starts with, and nothing else here holds. */
const CANARY = "CANARY";

const canaries = (text: string): number => text.split(CANARY).length - 1;

/** The answer with a canary in every field but `AccountId`, which is given. */
const markedAnswer = (accountId: unknown): Record<string, unknown> => ({
  ...Object.fromEntries(MARKED.map((name) => [name, `${CANARY}-${name}`])),
  AccountId: accountId,
  Roles: [`${CANARY}-Roles`],
});

const MARKED_ID = `${CANARY}-AccountId`;

/** How many canaries the marked answer holds with a marked id: one per field, one role and the id. */
const MARKS = MARKED.length + 2;

/**
 * The five ways a marked answer can fail a client. Four fail this
 * operation. The first cannot: the operation decodes `AccountId` alone,
 * so a neighbouring field of the wrong type is not looked at, and the
 * answer is read. Its row holds that, and that nothing marked is in what
 * was read or traced.
 */
const NEIGHBOUR = {
  what: "a neighbouring field of the wrong type",
  reply: () => answering({ ...markedAnswer(ID), Email: [`${CANARY}-Email`] }),
};

const FAILURES: ReadonlyArray<{
  readonly what: string;
  readonly reply: () => Response;
  readonly tag: "ApiDrift" | "ApiGarbled";
}> = [
  {
    what: "the wrong shape whole: a list where the account is",
    reply: () => answering([markedAnswer(MARKED_ID)]),
    tag: "ApiDrift",
  },
  {
    what: "AccountId itself of the wrong kind",
    reply: () => answering(markedAnswer([`${MARKED_ID}-in-a-list`])),
    tag: "ApiDrift",
  },
  {
    what: "the marked answer under a success status the spec does not declare",
    reply: () => answering(markedAnswer(MARKED_ID), 202),
    tag: "ApiDrift",
  },
  {
    what: "the marked answer cut short and sent as text/plain",
    reply: () =>
      new Response(JSON.stringify(markedAnswer(MARKED_ID)).slice(0, 120), {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    tag: "ApiGarbled",
  },
];

/** Everywhere a failure, or a value, and its exchange can be read from, as text. */
const readings = (subject: unknown, events: ReadonlyArray<TraceEvent>) => ({
  described: describeCause(subject),
  inspected: Bun.inspect(subject),
  inspectedDeep: Bun.inspect(subject, { depth: 50 }),
  json: JSON.stringify(subject) ?? "",
  trace: JSON.stringify(events),
});

const count = (texts: Record<string, string>): Record<string, number> =>
  Object.fromEntries(
    Object.entries(texts).map(([where, text]) => [where, canaries(text)]),
  );

const NOWHERE = {
  described: 0,
  inspected: 0,
  inspectedDeep: 0,
  json: 0,
  trace: 0,
};

describe("the marked answer", () => {
  test("holds a canary at every field, each its own, and the text cut short still holds some", () => {
    const text = JSON.stringify(markedAnswer(MARKED_ID));
    expect(canaries(text)).toBe(MARKS);
    expect(new Set(text.match(/CANARY-[A-Za-z]+/g)).size).toBe(MARKS);
    expect(canaries(text.slice(0, 120))).toBeGreaterThan(2);
  });
});

for (const mount of MOUNTS) {
  describe(`a marked answer, ${mount}`, () => {
    effectTest(
      "read: the id is the answer's, and nothing marked is in it or in the trace",
      () =>
        Effect.gen(function* () {
          const { account, events } = yield* scenario(mount, () =>
            answering(markedAnswer(ID)),
          );
          const id = yield* account.id;
          expect<string>(id).toBe(ID);
          expect(count(readings(id, events))).toEqual(NOWHERE);
        }),
    );

    effectTest(
      `${NEIGHBOUR.what}: the field is not read, so the id is answered, and nothing marked is in it or in the trace`,
      () =>
        Effect.gen(function* () {
          const { account, events } = yield* scenario(mount, NEIGHBOUR.reply);
          const id = yield* account.id;
          expect<string>(id).toBe(ID);
          expect(count(readings(id, events))).toEqual(NOWHERE);
          expect(events).toContainEqual({
            kind: "body-not-shown",
            side: "response",
          });
        }),
    );

    effectTest(
      `${NEIGHBOUR.what}: the control, the same answer through the operation with nothing around it, is traced with its canaries`,
      () =>
        Effect.gen(function* () {
          const { bare, events } = yield* scenario(mount, NEIGHBOUR.reply);
          const api = yield* bare;
          yield* api.readUser;
          expect(canaries(JSON.stringify(events))).toBeGreaterThan(0);
        }),
    );

    for (const { what, reply, tag } of FAILURES) {
      effectTest(
        `${what}: the failure holds no canary, described, inspected or as JSON, and the trace holds none`,
        () =>
          Effect.gen(function* () {
            const { account, events, seen } = yield* scenario(mount, reply);
            const failure = yield* Effect.flip(account.id);
            expect(failure._tag).toBe(tag);
            expect(seen).toHaveLength(1);
            expect(count(readings(failure, events))).toEqual(NOWHERE);
            expect(events).toContainEqual({
              kind: "body-not-shown",
              side: "response",
            });
          }),
      );

      effectTest(
        `${what}: the control, the same answer through the operation with nothing around it, holds canaries`,
        () =>
          Effect.gen(function* () {
            const { bare, events } = yield* scenario(mount, reply);
            const api = yield* bare;
            const failure = yield* Effect.flip(withApiFailures(api.readUser));
            expect(failure._tag).toBe(tag);
            const found = count(readings(failure, events));
            // The failure itself quotes the answer when nothing covers it.
            expect(
              (found.described ?? 0) +
                (found.inspectedDeep ?? 0) +
                (found.json ?? 0),
            ).toBeGreaterThan(0);
            // The trace is where the body always is when nothing covers it.
            expect(found.trace).toBeGreaterThan(0);
          }),
      );
    }
  });
}

describe("accountIdFrom", () => {
  test("a text that is not empty is the id as it is; null, nothing and the empty text are none", () => {
    expect<ReadonlyArray<string | null>>(
      [" a ", "0", "x"].map((text) => Option.getOrNull(accountIdFrom(text))),
    ).toEqual([" a ", "0", "x"]);
    expect(
      [null, undefined, ""].map((text) => Option.isNone(accountIdFrom(text))),
    ).toEqual([true, true, true]);
  });
});

/**
 * The `Studio` port, live: `@bunny.net/database-studio`'s page and API on
 * 127.0.0.1, over the database at its own address. The address and token are
 * resolved as `Sql`'s are (`runCredentials`) and stay in this process:
 * the browser gets rows and a session token for this run, never the database's.
 * A token made for the run is made again before it expires, as `Sql`'s is.
 *
 * The studio is loaded only when it's served, so no other command pays for it.
 */
import { Api } from "@bunny.net/catalogue";
import { connect, type SqlValue } from "@bunny.net/database-client";
import type { StudioOptions } from "@bunny.net/database-studio";
import { Studio, StudioFailed } from "@bunny.net/domain";
import { Clock, Console, Effect, Layer, Redacted, Semaphore } from "effect";
import { outputMode } from "./output.ts";
import { MARGIN_MS, RunDatabase, runCredentials } from "./sql.ts";

const failed = (error: unknown) => new StudioFailed({ reason: error instanceof Error ? error.message : String(error) });

export const studioLive: Layer.Layer<Studio, never, Api> = Layer.effect(
  Studio,
  Effect.gen(function* () {
    const api = yield* Api;
    const given = yield* RunDatabase;
    const json = (yield* outputMode) === "json";
    return {
      serve: (database, { port }) =>
        Effect.gen(function* () {
          const open = Effect.gen(function* () {
            const { url, token, expires } = yield* runCredentials(database).pipe(
              Effect.provideService(Api, api),
              Effect.provideService(RunDatabase, given),
            );
            const connection = connect({
              url,
              authToken: Redacted.value(token),
              headers: { "User-Agent": "bunny-cli (db studio)" },
            });
            return { connection, expires: expires ?? Number.POSITIVE_INFINITY };
          });
          let current = yield* open;
          // One at a time: a page asks for its rows and their count together.
          const renewing = yield* Semaphore.make(1);
          const connection = renewing.withPermits(1)(
            Effect.gen(function* () {
              if (current.expires - MARGIN_MS <= (yield* Clock.currentTimeMillis)) current = yield* open;
              return current.connection;
            }),
          );
          const statement = (
            sql: string,
            args: ReadonlyArray<unknown> = [],
          ): ReturnType<StudioOptions["client"]["prepare"]> => ({
            bind: (...values) => statement(sql, values),
            run: async () =>
              (await Effect.runPromise(connection))
                .prepare(sql)
                .bind(...(args as Array<SqlValue>))
                .run(),
          });
          const running = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: async () => {
                const { startStudio } = await import("@bunny.net/database-studio");
                return startStudio({
                  client: { prepare: statement },
                  port,
                  onError: (message) => console.error(message),
                });
              },
              catch: failed,
            }),
            (studio) => Effect.promise(() => studio.close()),
          );
          // The one document of a run that ends with Ctrl+C, so it's printed as soon as there's a page to open.
          yield* Console.log(
            json
              ? JSON.stringify({ database, url: running.url })
              : `Studio running at ${running.url}\nPress Ctrl+C to stop.`,
          );
          return { url: running.url, stopped: Effect.never };
        }),
    };
  }),
);

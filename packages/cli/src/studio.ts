/**
 * The `Studio` port, live: `@bunny.net/database-studio`'s page and API on
 * 127.0.0.1, over the database at its own address. The address and token are
 * resolved as `Sql`'s are (`runCredentials`) and stay in this process:
 * the browser gets rows and a session token for this run, never the database's.
 *
 * The studio is loaded only when it's served, so no other command pays for it.
 */
import { Api } from "@bunny.net/catalogue";
import { connect } from "@bunny.net/database-client";
import { Studio, StudioFailed } from "@bunny.net/domain";
import { Console, Effect, Layer, Redacted } from "effect";
import { outputMode } from "./output.ts";
import { RunDatabase, runCredentials, TOKEN_MINUTES } from "./sql.ts";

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
          const { url, token, generated } = yield* runCredentials(database).pipe(
            Effect.provideService(Api, api),
            Effect.provideService(RunDatabase, given),
          );
          const running = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: async () => {
                const { startStudio } = await import("@bunny.net/database-studio");
                const client = connect({
                  url,
                  authToken: Redacted.value(token),
                  headers: { "User-Agent": "bunny-cli (db studio)" },
                });
                return startStudio({ client, port, onError: (message) => console.error(message) });
              },
              catch: failed,
            }),
            (studio) => Effect.promise(() => studio.close()),
          );
          // The one document of a run that ends with Ctrl+C, so it's printed as soon as there's a page to open.
          yield* Console.log(
            json
              ? JSON.stringify({ database, url: running.url })
              : [
                  `Studio running at ${running.url}`,
                  ...(generated ? [`Its database token expires in ${TOKEN_MINUTES} minutes.`] : []),
                  "Press Ctrl+C to stop.",
                ].join("\n"),
          );
          return { url: running.url, stopped: Effect.never };
        }),
    };
  }),
);

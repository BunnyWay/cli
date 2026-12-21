/**
 * What you can do with a database, through the `Api` port.
 *
 * `create` works out the storage region when none is given, makes the
 * database, and reads it back: its answer is only the id, and the address
 * is the API's to say. A failure after it exists is `Incomplete`, with its id.
 */
import { CommandInputError, read } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type { DbCreateInput, DbQuickstartInput, DbStudioInput, DbUpdateInput } from "../generated/inputs.ts";
import { parseDotenv } from "../kernel/dotenv.ts";
import { InvalidObject, notFoundAs, stoppedAt } from "../kernel/errors.ts";
import { DatabaseId, idFrom } from "../kernel/ids.ts";
import { Browser, Progress, Studio, Workspace } from "../kernel/ports/index.ts";
import { databaseFromResources, storageRegionFor } from "./mapping.ts";
import { envConnects, type Quickstart, type QuickstartArgs, type StudioRun } from "./model.ts";

const OBJECT = "Database";

export const readDatabase = (id: DatabaseId) =>
  Effect.gen(function* () {
    const answer = yield* read("db.get", { params: { db_id: id } }).pipe(notFoundAs(OBJECT, id));

    return yield* databaseFromResources(answer.Db);
  });

/** The storage region given, or the one near the first primary region. */
const storageRegion = (input: DbCreateInput) =>
  Effect.gen(function* () {
    if (input.storageRegion !== undefined) return input.storageRegion;
    const primary = input.primaryRegions[0];
    const found = storageRegionFor(yield* read("db.regions", { params: {} }), primary);
    if (!found) return yield* new CommandInputError({ message: `No storage region for ${primary}` });
    return found;
  });

export const createDatabase = (input: DbCreateInput) =>
  Effect.gen(function* () {
    const created = yield* read("db.create", {
      params: {},
      body: {
        Name: input.name,
        PrimaryRegions: input.primaryRegions,
        ReplicasRegions: input.replicaRegions ?? [],
        StorageRegion: yield* storageRegion(input),
      },
    });
    const id = Option.getOrUndefined(idFrom(DatabaseId, created.DbId));
    if (id === undefined) {
      return yield* new InvalidObject({
        object: OBJECT,
        id: created.DbId,
        issue: "the API didn't say the new database's id",
      });
    }

    return yield* readDatabase(id).pipe(
      Effect.mapError(stoppedAt("Reading the new database back", { database: { id, name: input.name } }, id)),
    );
  });

/** Move the primaries or replicas. The answer is the database as it now is. */
export const updateDatabase = (id: DatabaseId, input: DbUpdateInput) =>
  Effect.gen(function* () {
    const answer = yield* read("db.update", {
      params: { db_id: id },
      body: {
        ...(input.primaryRegions !== undefined ? { PrimaryRegions: input.primaryRegions } : {}),
        ...(input.replicaRegions !== undefined ? { ReplicasRegions: input.replicaRegions } : {}),
      },
    });

    // The answer is the database as changed; a dry run's stand-in has none, so it reads what's there.
    return yield* answer.Db ? databaseFromResources(answer.Db) : readDatabase(id);
  });

/** A new full-access token for the database. */
export const createToken = (id: DatabaseId) =>
  Effect.map(
    read("db.tokens.create", { params: { db_id: id }, body: { Authorization: "full-access" } }),
    (answer) => answer.Token,
  );

/**
 * `db quickstart`: what to install and the code that connects, and the URL
 * and (when asked for) a new full-access token for .env. A project whose .env
 * already connects to this database keeps its token: no new one is made.
 */
export const quickstart = (args: QuickstartArgs, id: DatabaseId, input: DbQuickstartInput) =>
  Effect.gen(function* () {
    const snippet = args.snippets[input.language];
    if (!snippet) return yield* new CommandInputError({ message: `No quickstart for ${input.language}` });
    const database = yield* readDatabase(id);
    const env = (yield* (yield* Workspace).read(".env")) ?? "";
    const kept = envConnects(parseDotenv(env).entries, args.env, database.url);
    const token = input.newToken && !kept ? yield* createToken(id) : undefined;
    const tokenFrom = kept ? "kept" : token !== undefined ? "minted" : "none";
    const note = {
      minted: `Made a full-access token for ${args.env.token}. It isn't shown: save it to .env, and keep it on the server.`,
      kept: `.env already connects to ${database.name}, so it keeps its token.`,
      none: `Set ${args.env.token} to a token from \`bunny db tokens create ${database.name}\` (or run this again with --new-token).`,
    }[tokenFrom];

    return {
      database: { id, name: database.name },
      url: database.url,
      language: snippet.title,
      install: snippet.install,
      code: snippet.code,
      variables: args.env,
      tokenFrom,
      ...(token !== undefined ? { token } : {}),
      note,
    } satisfies Quickstart;
  });

/** `db studio`: serve the database's page and open it, until it's stopped. No browser is no reason to stop. */
export const openStudio = (id: DatabaseId, input: DbStudioInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* Studio.use((port) => port.serve(id, { port: input.port }));
      if (input.open) {
        yield* Browser.use((port) => port.open(running.url)).pipe(
          Effect.catchTag("BrowserFailed", (error) =>
            Progress.use((port) => port.report({ _tag: "Noted", message: `Couldn't open a browser: ${error.reason}` })),
          ),
        );
      }
      yield* running.stopped;
      return { database: id, url: running.url } satisfies StudioRun;
    }),
  );

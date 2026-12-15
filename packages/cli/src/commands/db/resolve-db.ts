import { Progress } from "@bunny.net/effect-kit";
import type { createDbClient } from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import { Effect } from "effect";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest } from "@/core/manifest.ts";
import { readEnvValue } from "@/utils/env-file.ts";
import { fetchAllDatabases } from "./api.ts";
import { answered, refuse } from "./commands.ts";
import {
  DATABASE_MANIFEST,
  type DatabaseManifest,
  ENV_DATABASE_URL,
} from "./constants.ts";

type Database = Pick<components["schemas"]["Database2"], "id" | "name" | "url">;

export interface ResolvedDb {
  id: Database["id"];
  /** Database name when known from the manifest, env lookup, or prompt selection. */
  name?: Database["name"];
  source: "argument" | "manifest" | "env" | "prompt";
}

/** The database URL in the nearest `.env`, walking up the directory tree. */
export function findDbUrlFromEnv(): string | undefined {
  return readEnvValue(ENV_DATABASE_URL)?.value;
}

/**
 * Resolve a database ID: the explicit argument, then `.bunny/database.json`
 * (written by `bunny db link`), then `BUNNY_DATABASE_URL` in `.env` matched
 * against the account's databases, then a picker.
 */
export const resolveDbId = (
  client: ReturnType<typeof createDbClient>,
  databaseId: Database["id"] | undefined,
) =>
  Effect.gen(function* () {
    if (databaseId) return { id: databaseId, source: "argument" } as ResolvedDb;

    const manifest = yield* fromLegacy(() =>
      loadManifest<DatabaseManifest>(DATABASE_MANIFEST),
    );
    if (manifest.id) {
      return {
        id: manifest.id,
        name: manifest.name,
        source: "manifest",
      } as ResolvedDb;
    }

    const url = yield* fromLegacy(findDbUrlFromEnv);
    const fetch = fromLegacy(() => fetchAllDatabases(client));
    const allDatabases = yield* url
      ? fetch
      : Progress.step("Fetching databases...")(fetch);

    if (url) {
      const match = allDatabases.find((db) => db.url === url);
      if (!match) {
        return yield* refuse(
          `No database found matching ${ENV_DATABASE_URL}: ${url}`,
        );
      }
      return { id: match.id, name: match.name, source: "env" } as ResolvedDb;
    }

    if (allDatabases.length === 0) {
      return yield* refuse(
        "No databases found.",
        'Run "bunny db create" to create one.',
      );
    }

    const prompt = yield* Prompt;
    const selected = yield* answered("No database selected.")(
      prompt.select({
        message: "Select a database:",
        choices: allDatabases.map((db) => ({
          title: `${db.name} (${db.id})`,
          value: db,
        })),
      }),
    );
    return {
      id: selected.id,
      name: selected.name,
      source: "prompt",
    } as ResolvedDb;
  });

/** Where an implicit database came from, as the dim line under a command's header says it. */
export const sourceNote = (source: ResolvedDb["source"]): string | undefined =>
  source === "env"
    ? "from .env"
    : source === "manifest"
      ? "from .bunny/database.json"
      : undefined;

/** Print `Database: <label> (from ...)` when the database was not named on the command line. */
export const noteSource = (resolved: ResolvedDb, label: string) =>
  Effect.gen(function* () {
    const note = sourceNote(resolved.source);
    if (note === undefined) return;
    const output = yield* Output;
    yield* output.dim(`Database: ${label} (${note})`);
  });

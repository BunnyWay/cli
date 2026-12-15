import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { readEnvValue, removeEnvValue } from "@/utils/env-file.ts";
import { fetchDatabase } from "./api.ts";
import { databaseIdPositional, db } from "./commands.ts";
import {
  ARG_DATABASE_ID,
  DATABASE_MANIFEST,
  type DatabaseManifest,
  ENV_DATABASE_AUTH_TOKEN,
  ENV_DATABASE_URL,
} from "./constants.ts";
import { dbClient } from "./credentials.ts";
import { resolveDbId, sourceNote } from "./resolve-db.ts";

interface DeleteArgs {
  readonly databaseId?: string;
  readonly force?: boolean;
}

/** `bunny db delete`: permanently delete a database, after a yes and its name typed back, unless `--force`. */
export const dbDeleteLeaf = toLeaf(
  db.native<DeleteArgs>()({
    command: `delete [${ARG_DATABASE_ID}]`,
    aliases: ["rm"],
    describe: "Delete a database.",
    examples: [
      ["$0 db delete db_01KCH…", "Interactive — double confirmation"],
      ["$0 db delete db_01KCH… --force", "Skip confirmation prompts"],
      [
        "$0 db delete db_01KCH… --force --output json",
        "JSON output for scripting",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const { id, source } = yield* resolveDbId(client, args.databaseId);
        const database = yield* Progress.step("Fetching database...")(
          fromLegacy(() => fetchDatabase(client, id)),
        );
        const note = sourceNote(source);
        if (note !== undefined) {
          const out = yield* Output;
          yield* out.dim(`Database: ${database.name} (${id}, ${note})`);
        }
        const sure =
          (yield* gateUnlessForced(
            args.force,
            `Delete database "${database.name}" (${id})? This cannot be undone.`,
          )) &&
          (args.force ||
            (yield* Effect.flatMap(Prompt, (prompt) =>
              prompt.typedGate(database.name),
            )));
        if (!sure) return Declined;
        return { client, database };
      }),
    program: ({ client, database }) =>
      Progress.step("Deleting database...")(
        fromLegacy(async () => {
          await client.DELETE("/v2/databases/{db_id}", {
            params: { path: { db_id: database.id } },
          });
          return database;
        }),
      ),
    render: (database) =>
      Effect.flatMap(Output, (out) =>
        out.success(`Database "${database.name}" (${database.id}) deleted.`),
      ),
    // Tidy what still points at the deleted database: the link silently, `.env` only when asked.
    after: (database) =>
      Effect.gen(function* () {
        const out = yield* Output;
        const manifest = yield* fromLegacy(() =>
          loadManifest<DatabaseManifest>(DATABASE_MANIFEST),
        );
        if (manifest.id === database.id) {
          yield* fromLegacy(() => removeManifest(DATABASE_MANIFEST));
          yield* out.dim("Removed stale .bunny/database.json.");
        }

        const envUrl = yield* fromLegacy(() => readEnvValue(ENV_DATABASE_URL));
        if (!envUrl || !database.url || envUrl.value !== database.url) return;
        const prompt = yield* Prompt;
        const clean = yield* prompt.offer({
          message: `Remove ${ENV_DATABASE_URL} from ${envUrl.envPath}?`,
        });
        if (!clean) return;
        const removedToken = yield* fromLegacy(() => {
          removeEnvValue(ENV_DATABASE_URL, envUrl.envPath);
          const envToken = readEnvValue(ENV_DATABASE_AUTH_TOKEN);
          if (envToken && envToken.envPath === envUrl.envPath) {
            removeEnvValue(ENV_DATABASE_AUTH_TOKEN, envToken.envPath);
            return true;
          }
          return false;
        });
        yield* out.success(
          removedToken
            ? `Removed ${ENV_DATABASE_URL} and ${ENV_DATABASE_AUTH_TOKEN} from ${envUrl.envPath}`
            : `Removed ${ENV_DATABASE_URL} from ${envUrl.envPath}`,
        );
      }),
    json: (database) => ({ db_id: database.id, deleted: true }),
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompts", { alias: "f" }),
    },
  },
);

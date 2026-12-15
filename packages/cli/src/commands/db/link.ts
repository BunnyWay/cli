import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { fetchAllDatabases, fetchDatabase } from "./api.ts";
import { answered, databaseIdPositional, db, refuse } from "./commands.ts";
import {
  ARG_DATABASE_ID,
  DATABASE_MANIFEST,
  type DatabaseManifest,
} from "./constants.ts";
import { dbClient } from "./credentials.ts";

interface LinkArgs {
  readonly databaseId?: string;
}

/** `bunny db link`: record the database in `.bunny/database.json` so later commands find it. */
export const dbLinkLeaf = toLeaf(
  db.native<LinkArgs>()({
    command: `link [${ARG_DATABASE_ID}]`,
    describe: "Link the current directory to a database.",
    examples: [
      ["$0 db link", "Interactive selection"],
      ["$0 db link db_01KCHBG8C5KSFGG0VRNFQ7EK7X", "Direct link by ID"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const given = args.databaseId;
        if (given) {
          return yield* Progress.step("Fetching database...")(
            fromLegacy(() => fetchDatabase(client, given)),
          );
        }
        const all = yield* Progress.step("Fetching databases...")(
          fromLegacy(() => fetchAllDatabases(client)),
        );
        if (all.length === 0) {
          return yield* refuse(
            "No databases found.",
            'Run "bunny db create" to create one.',
          );
        }
        const prompt = yield* Prompt;
        return yield* answered("Link cancelled.")(
          prompt.select({
            message: "Select a database to link:",
            choices: all
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((database) => ({
                title: `${database.name} (${database.id})`,
                value: database,
              })),
          }),
        );
      }),
    program: (database) =>
      fromLegacy(() => {
        saveManifest<DatabaseManifest>(DATABASE_MANIFEST, {
          id: database.id,
          name: database.name,
        });
        return { id: database.id, name: database.name };
      }),
    render: (linked) =>
      Effect.flatMap(Output, (out) =>
        out.success(`Linked to ${linked.name} (${linked.id}).`),
      ),
    json: (linked) => linked,
    jsonStyle: "compact",
    errors: {},
  }),
  { positionals: { databaseId: databaseIdPositional } },
);

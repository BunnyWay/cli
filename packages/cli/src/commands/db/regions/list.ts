import { Effect } from "effect";
import { databaseIdPositional, db } from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID } from "@/commands/db/constants.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { loadRegions, regionRows } from "./shared.ts";

interface ListArgs {
  readonly databaseId?: string;
}

/** `bunny db regions list`: a database's primary and replica regions. */
export const dbRegionsListLeaf = toLeaf(
  db.native<ListArgs>()({
    command: `list [${ARG_DATABASE_ID}]`,
    aliases: ["ls"],
    describe: "List configured regions for a database.",
    examples: [
      ["$0 db regions list", "List regions for auto-detected database"],
      ["$0 db regions list --output json", "JSON output for scripting"],
    ],
    prepare: (args) => loadRegions(args, "Fetching regions..."),
    program: (loaded) => Effect.succeed(loaded),
    render: ({ db: database, regionNames }, { output }) =>
      Effect.gen(function* () {
        const out = yield* Output;
        const rows = regionRows(
          regionNames,
          database.primary_regions,
          database.replicas_regions,
        );
        if (rows.length === 0) {
          yield* out.info("No regions configured.");
          return;
        }
        yield* out.log(formatTable(["Type", "Name", "ID"], rows, output));
      }),
    json: ({ id, db: database }) => ({
      db_id: id,
      primary_regions: database.primary_regions,
      replicas_regions: database.replicas_regions,
    }),
    errors: {},
  }),
  { positionals: { databaseId: databaseIdPositional } },
);

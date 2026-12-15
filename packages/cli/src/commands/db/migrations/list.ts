import { relative } from "node:path";
import { Effect } from "effect";
import { db } from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID } from "@/commands/db/constants.ts";
import {
  databaseTarget,
  resolveCredentials,
} from "@/commands/db/credentials.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { connectForMigrations } from "./client.ts";
import { DEFAULT_MIGRATIONS_PATTERN, MIGRATIONS_TABLE } from "./constants.ts";
import { migrationHistoryIssues, warnOnDrift } from "./drift.ts";
import {
  discoverMigrations,
  migrationStatuses,
  pendingMigrations,
  readApplied,
  resolveMigrationsDir,
} from "./engine.ts";
import { type MigrationTargetArgs, migrationTargetSpecs } from "./flags.ts";

const STATE_LABELS = {
  applied: "Applied",
  pending: "Pending",
  modified: "Modified",
  missing: "Missing",
  out_of_order: "Out of order",
} as const;

/** `bunny db migrations list`: the migration files on disk against what the database has recorded. */
export const dbMigrationsListLeaf = toLeaf(
  db.native<MigrationTargetArgs>()({
    command: `list [${ARG_DATABASE_ID}]`,
    aliases: ["ls", "status"],
    describe: "Show which migrations have been applied.",
    examples: [
      ["$0 db migrations list", "Show applied and pending migrations"],
      ["$0 db migrations list --output json", "JSON output for scripting"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const pattern = args.pattern ?? DEFAULT_MIGRATIONS_PATTERN;
        const { dir, detected } = yield* fromLegacy(() =>
          resolveMigrationsDir(args.dir),
        );
        const files = yield* fromLegacy(() => discoverMigrations(dir, pattern));
        const displayDir = relative(process.cwd(), dir) || ".";
        const out = yield* Output;
        const text = args.output !== "json";
        if (detected && text) yield* out.dim(`Using ${displayDir}`);

        const { url, token, databaseId } = yield* resolveCredentials({
          url: args.url,
          token: args.token,
          databaseId: args.databaseId,
          profile: args.profile,
          apiKey: args.apiKey,
          verbose: args.verbose,
        });
        const target = databaseTarget(url, databaseId);
        if (text) yield* out.dim(`Database: ${target.label}`);
        return { dir, pattern, files, displayDir, url, token, target };
      }),
    program: (plan) =>
      fromLegacy(async () => {
        const client = connectForMigrations({
          url: plan.url,
          authToken: plan.token,
        });
        // Don't create the tracking table from a read-only command.
        const applied = await readApplied(client);
        return {
          ...plan,
          statuses: migrationStatuses(plan.files, applied),
          pending: pendingMigrations(plan.files, applied).length,
          nested:
            plan.pattern === DEFAULT_MIGRATIONS_PATTERN
              ? discoverMigrations(plan.dir, "**/*.sql").length
              : 0,
        };
      }),
    render: (listed, { output }) =>
      Effect.gen(function* () {
        const out = yield* Output;
        if (listed.statuses.length === 0) {
          yield* out.info(`No migrations found in ${listed.displayDir}.`);
          yield* out.dim(
            listed.nested > 0
              ? 'Nested SQL files were found. Pass a matching glob such as `--pattern "*/migration.sql"`.'
              : "Run `bunny db migrations create <name>` to add one.",
          );
          return;
        }

        yield* out.log(
          formatTable(
            ["Migration", "State", "Applied"],
            listed.statuses.map((s) => [
              s.name,
              STATE_LABELS[s.state],
              s.appliedAt ?? "-",
            ]),
            output,
          ),
        );

        const { pending } = listed;
        const issues = migrationHistoryIssues(listed.statuses).length;
        yield* out.log("");
        yield* out.dim(
          pending === 0
            ? issues === 0
              ? "Up to date."
              : "No pending migrations; history needs attention."
            : `${pending} pending. Run \`bunny db migrations apply\` to apply ${pending === 1 ? "it" : "them"}.`,
        );
        yield* warnOnDrift(listed.statuses);
      }),
    json: (listed) => ({
      dir: listed.displayDir,
      pattern: listed.pattern,
      table: MIGRATIONS_TABLE,
      target: {
        database_id: listed.target.databaseId,
        host: listed.target.host,
      },
      migrations: listed.statuses.map((s) => ({
        name: s.name,
        state: s.state,
        applied_at: s.appliedAt ?? null,
      })),
    }),
    errors: {},
  }),
  migrationTargetSpecs,
);

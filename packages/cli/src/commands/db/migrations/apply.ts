import { relative } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { db } from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID, TOKEN_TTL_MINUTES } from "@/commands/db/constants.ts";
import {
  databaseTarget,
  resolveCredentials,
} from "@/commands/db/credentials.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { errorMessage, UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { connectForMigrations } from "./client.ts";
import { DEFAULT_MIGRATIONS_PATTERN, MIGRATIONS_TABLE } from "./constants.ts";
import {
  assertMigrationHistorySafe,
  migrationHistoryIssues,
  warnOnDrift,
} from "./drift.ts";
import {
  applyMigration,
  discoverMigrations,
  ensureMigrationsTable,
  migrationStatements,
  migrationStatuses,
  pendingMigrations,
  readApplied,
  resolveMigrationsDir,
} from "./engine.ts";
import { type MigrationTargetArgs, migrationTargetSpecs } from "./flags.ts";

interface ApplyArgs extends MigrationTargetArgs {
  readonly dryRun?: boolean;
  readonly force?: boolean;
  readonly allowDrift?: boolean;
}

/**
 * `bunny db migrations apply`: every pending migration, in filename order.
 * Each file runs as one atomic batch with its tracking row; the run stops at
 * the first failure and leaves the rest pending.
 */
export const dbMigrationsApplyLeaf = toLeaf(
  db.nativeFlow<ApplyArgs>()({
    command: `apply [${ARG_DATABASE_ID}]`,
    describe: "Apply pending migrations to a database.",
    examples: [
      ["$0 db migrations apply", "Apply all pending migrations"],
      [
        "$0 db migrations apply --dry-run",
        "Show what would run without writing",
      ],
      ["$0 db migrations apply --dir drizzle", "Apply drizzle-kit output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const out = yield* Output;
        const json = args.output === "json";
        const pattern = args.pattern ?? DEFAULT_MIGRATIONS_PATTERN;

        const { dir, detected } = yield* fromLegacy(() =>
          resolveMigrationsDir(args.dir),
        );
        const displayDir = relative(process.cwd(), dir) || ".";
        const files = yield* fromLegacy(() => {
          const found = discoverMigrations(dir, pattern);
          if (found.length > 0) return found;
          const nested =
            pattern === DEFAULT_MIGRATIONS_PATTERN
              ? discoverMigrations(dir, "**/*.sql")
              : [];
          throw new UserError(
            `No migrations matched ${pattern} in ${displayDir}.`,
            nested.length > 0
              ? 'Nested SQL files were found. Pass a matching glob such as `--pattern "*/migration.sql"`.'
              : "Run `bunny db migrations create <name>` to add one.",
          );
        });

        if (detected && !json) yield* out.dim(`Using ${displayDir}`);

        const { url, token, tokenGenerated, databaseId } =
          yield* resolveCredentials({
            url: args.url,
            token: args.token,
            databaseId: args.databaseId,
            profile: args.profile,
            apiKey: args.apiKey,
            verbose: args.verbose,
          });
        if (tokenGenerated && !json) {
          yield* out.dim(
            `Session active for ${TOKEN_TTL_MINUTES} minutes. Re-run after that to reconnect.`,
          );
        }

        const client = connectForMigrations({ url, authToken: token });
        const target = databaseTarget(url, databaseId);
        if (!json) yield* out.dim(`Database: ${target.label}`);

        // Read without creating the table, so --dry-run and a declined confirm leave the database untouched.
        const applied = yield* fromLegacy(() => readApplied(client));
        const statuses = migrationStatuses(files, applied);
        const pending = pendingMigrations(files, applied);
        const issues = migrationHistoryIssues(statuses);

        // `pending` is what was outstanding at the start; `done` is what actually ran.
        const report = (done: string[]) => ({
          dir: displayDir,
          pattern,
          target,
          planned: pending.map((f) => f.name),
          applied: done,
          remaining: pending
            .filter((file) => !done.includes(file.name))
            .map((file) => file.name),
          issues: issues.map(({ name, state }) => ({ name, state })),
          dryRun: Boolean(args.dryRun),
        });

        if (pending.length === 0) {
          if (!json) {
            yield* out.success(
              issues.length === 0
                ? "Already up to date."
                : "No pending migrations.",
            );
            yield* warnOnDrift(statuses);
          }
          return report([]);
        }

        if (!json) {
          yield* out.log(
            `${pending.length} pending migration${pending.length === 1 ? "" : "s"}:`,
          );
          for (const file of pending) yield* out.log(`  ${file.name}`);
          yield* out.log("");
          yield* warnOnDrift(statuses);
        }

        yield* fromLegacy(() =>
          assertMigrationHistorySafe(statuses, Boolean(args.allowDrift)),
        );

        // Parse every pending file before the first write, so a malformed later file cannot leave the run half-complete.
        const prepared = yield* fromLegacy(
          () =>
            new Map(
              pending.map((file) => [file.name, migrationStatements(file)]),
            ),
        );

        if (args.dryRun) {
          if (!json) yield* out.dim("Dry run: nothing was applied.");
          return report([]);
        }

        // Prompt only when a human is watching, so CI and agent runs aren't blocked.
        const interactivity = yield* Interactivity;
        const ask =
          !args.force && (yield* interactivity.canPrompt(args.output));
        if (ask) {
          const prompt = yield* Prompt;
          const sure = yield* prompt.gate({
            message: `Apply to ${target.label}?`,
            initial: true,
          });
          if (!sure) {
            yield* out.log("Cancelled.");
            return report([]);
          }
        }

        yield* fromLegacy(() => ensureMigrationsTable(client));

        const done: string[] = [];
        for (const file of pending) {
          const run = fromLegacy(async () => {
            try {
              return await applyMigration(client, file, {
                statements: prepared.get(file.name),
              });
            } catch (err: unknown) {
              // The failed file rolled back, so it is still pending along with everything unattempted.
              throw new UserError(
                `${file.name} failed: ${errorMessage(err)}`,
                `${done.length} applied, ${pending.length - done.length} still pending. Fix ${file.name} and re-run.`,
              );
            }
          });
          const { statements } = yield* json
            ? run
            : Progress.step(`Applying ${file.name}...`)(run);
          done.push(file.name);
          if (!json) {
            yield* out.success(
              `${file.name} (${statements} statement${statements === 1 ? "" : "s"})`,
            );
          }
        }

        if (!json) {
          yield* out.log("");
          yield* out.success(
            `Applied ${done.length} migration${done.length === 1 ? "" : "s"}.`,
          );
        }
        return report(done);
      }),
    json: (result) => ({
      dir: result.dir,
      pattern: result.pattern,
      table: MIGRATIONS_TABLE,
      target: {
        database_id: result.target.databaseId,
        host: result.target.host,
      },
      planned: result.planned,
      applied: result.applied,
      remaining: result.remaining,
      issues: result.issues,
      dry_run: result.dryRun,
    }),
    errors: {},
  }),
  {
    positionals: migrationTargetSpecs.positionals,
    flags: {
      ...migrationTargetSpecs.flags,
      dryRun: flag.boolean(
        "dry-run",
        "List the migrations that would run, without applying them",
      ),
      force: flag.boolean("force", "Skip confirmation prompts", { alias: "f" }),
      allowDrift: flag.boolean(
        "allow-drift",
        "Apply despite modified, missing, or out-of-order history",
      ),
    },
  },
);

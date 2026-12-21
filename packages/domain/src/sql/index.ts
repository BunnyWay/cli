/**
 * A database's rows and migrations. The actions (`db shell`, `db migrations
 * create|list|apply`) are data in generator/overlay/database.ts → the IR,
 * needing `sql` (and `workspace` for files here), so only the CLI offers
 * them. What data can't say is registered here:
 *
 * - `databases.shell`: statements or a dot-command, through the `Sql` port.
 * - `databases.migrations.create`: the next numbered file.
 * - `databases.migrations.list`: the files against the tracking table.
 * - `databases.migrations.apply`: what's pending, each in one transaction.
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { MigrationFileDocument, MigrationList, MigrationRun, SqlOutput } from "./model.ts";
import { applyMigrations, createMigration, listMigrations, runShell } from "./usecases.ts";

export * from "./model.ts";
export { applyMigrations, checksum, createMigration, listMigrations, runShell, SHELL_HELP } from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { SqlOutput, MigrationFile: MigrationFileDocument, MigrationList, MigrationRun },
  actions: {
    "databases.shell": (_, id, input) => runShell(id, input),
    "databases.migrations.create": (_, __, input) => createMigration(input),
    "databases.migrations.list": (_, id, input) => listMigrations(id, input),
    "databases.migrations.apply": (_, id, input) => applyMigrations(id, input),
  },
};

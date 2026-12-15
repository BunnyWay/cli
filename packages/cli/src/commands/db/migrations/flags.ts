import { databaseIdPositional, withDefault } from "@/commands/db/commands.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import {
  ARG_DIR,
  ARG_PATTERN,
  DEFAULT_MIGRATIONS_PATTERN,
} from "./constants.ts";

/** The positional and flags `list` and `apply` share. */
export const migrationTargetSpecs = {
  positionals: { databaseId: databaseIdPositional },
  flags: {
    dir: flag.string(ARG_DIR, "Migrations directory (default: migrations)"),
    pattern: withDefault(
      flag.string(ARG_PATTERN, "Migration glob relative to --dir"),
      DEFAULT_MIGRATIONS_PATTERN,
    ),
    url: flag.string("url", "Database URL (skips API lookup)"),
    token: flag.string("token", "Auth token (skips token generation)"),
  },
} as const;

export interface MigrationTargetArgs {
  readonly databaseId?: string;
  readonly dir?: string;
  readonly pattern?: string;
  readonly url?: string;
  readonly token?: string;
}

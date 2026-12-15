import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { PrintMode, ShellLogger } from "@bunny.net/database-shell";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output, type OutputService } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import {
  databaseIdPositional,
  db,
  withChoices,
  withDefault,
} from "./commands.ts";
import {
  ARG_DATABASE_ID,
  databaseUserAgent,
  TOKEN_TTL_MINUTES,
} from "./constants.ts";
import { resolveCredentials } from "./credentials.ts";

const ARG_EXEC = "execute";
const PRINT_MODES = ["default", "table", "json", "csv", "markdown"];
const OUTPUT_TO_MODE: Partial<Record<string, PrintMode>> = {
  json: "json",
  csv: "csv",
  table: "table",
  markdown: "markdown",
};

interface ShellArgs {
  readonly databaseId?: string;
  readonly query?: string;
  readonly execute?: string;
  readonly mode?: string;
  readonly unmask?: boolean;
  readonly url?: string;
  readonly token?: string;
  readonly viewsDir?: string;
}

/** The shell engine's logger, writing through the command's `Output`. */
const shellLogger = (out: OutputService): ShellLogger => ({
  log: (msg?: string) => Effect.runSync(out.log(msg ?? "")),
  error: (msg: string) => Effect.runSync(out.error(msg)),
  warn: (msg: string) => Effect.runSync(out.warn(msg)),
  dim: (msg: string) => Effect.runSync(out.dim(msg)),
  success: (msg: string) => Effect.runSync(out.success(msg)),
});

/** `bunny db shell`: a SQL REPL, or one statement or `.sql` file with `-e` or a query positional. */
export const dbShellLeaf = toLeaf(
  db.nativeFlow<ShellArgs>()({
    command: `shell [${ARG_DATABASE_ID}] [query]`,
    describe: "Open an interactive SQL shell for a database.",
    examples: [
      ["$0 db shell", "Interactive REPL (auto-detect from .env)"],
      ['$0 db shell -e "SELECT 1"', "Execute a query and exit"],
      ["$0 db shell --mode json", "JSON output mode"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { createShellClient, startShell, executeQuery, executeFile } =
          yield* Effect.promise(() => import("@bunny.net/database-shell"));

        // A first positional that is not a database ID is the query.
        let databaseId = args.databaseId;
        let sql = args.execute ?? args.query;
        if (databaseId && !sql && !databaseId.startsWith("db_")) {
          sql = databaseId;
          databaseId = undefined;
        }

        const mode: PrintMode =
          (args.mode as PrintMode | undefined) ??
          OUTPUT_TO_MODE[args.output] ??
          "default";

        const credentials = yield* resolveCredentials({
          url: args.url,
          token: args.token,
          databaseId,
          profile: args.profile,
          apiKey: args.apiKey,
          verbose: args.verbose,
        });

        const out = yield* Output;
        if (
          credentials.tokenGenerated &&
          args.output !== "json" &&
          args.mode !== "json"
        ) {
          yield* out.dim(
            `Shell session active for ${TOKEN_TTL_MINUTES} minutes. Re-run after that to reconnect.`,
          );
        }

        const client = createShellClient({
          url: credentials.url,
          authToken: credentials.token,
          userAgent: databaseUserAgent("db shell"),
        });
        const logger = shellLogger(out);
        const masked = !args.unmask;
        const statement = sql;

        if (statement) {
          yield* fromLegacy(async () => {
            if (statement.endsWith(".sql") && existsSync(resolve(statement))) {
              await executeFile(client, statement, { mode, masked, logger });
              return;
            }
            try {
              await executeQuery(client, statement, { mode, masked, logger });
            } catch (err: unknown) {
              throw new UserError(
                err instanceof Error ? err.message : String(err),
              );
            }
          });
          return undefined;
        }

        yield* fromLegacy(async () => {
          try {
            await startShell({
              client,
              mode,
              masked,
              logger,
              databaseId: credentials.databaseId,
              viewsDir: args.viewsDir ? resolve(args.viewsDir) : undefined,
            });
          } catch (err: unknown) {
            throw new UserError(
              err instanceof Error ? err.message : String(err),
              `Use --${ARG_EXEC} to run a statement non-interactively.`,
            );
          }
        });
        return undefined;
      }),
    // The shell prints its own results, in the mode `--mode` chose.
    json: () => undefined,
    errors: {},
  }),
  {
    positionals: {
      databaseId: databaseIdPositional,
      query: positional.string(
        "query",
        "SQL statement to execute (exits after)",
      ),
    },
    flags: {
      execute: flag.string(ARG_EXEC, "Execute a SQL statement and exit", {
        alias: "e",
      }),
      mode: withDefault(
        withChoices(
          flag.string(
            "mode",
            "Output mode (default, table, json, csv, markdown)",
            { alias: "m" },
          ),
          PRINT_MODES,
        ),
        "default",
      ),
      unmask: flag.boolean("unmask", "Show sensitive column values unmasked"),
      url: flag.string("url", "Database URL (skips API lookup)"),
      token: flag.string("token", "Auth token (skips token generation)"),
      viewsDir: flag.string(
        "views-dir",
        "Directory for saved views (default: ~/.config/bunny/views/<db-id>/)",
      ),
    },
  },
);

/**
 * Bunny Database: databases, their tokens and regions.
 *
 * Owner: the Database team (see .github/CODEOWNERS).
 * Spec: specs/database.json.
 */
import { readTable, readText } from "./content.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

const regions = (required: boolean): ReadonlyArray<FieldOverlay> => [
  {
    key: "primaryRegions",
    type: "list",
    ...(required ? { required } : {}),
    description: "Regions the primaries run in, e.g. DE and NY. At least one",
  },
  { key: "replicaRegions", type: "list", description: "Regions with read replicas" },
];

/** The variables a project reads its database from, as the released CLI and `@bunny.net/database-client` name them. */
const DATABASE_ENV = { url: "BUNNY_DATABASE_URL", token: "BUNNY_DATABASE_AUTH_TOKEN" } as const;

/** `db quickstart`'s languages, each with its snippet: content/database/quickstart.jsonc. */
const QUICKSTART: Readonly<
  Record<string, { readonly title: string; readonly install: string; readonly code: string }>
> = Object.fromEntries(
  Object.entries(
    readTable<Record<string, { readonly title: string; readonly install: string; readonly code: string }>>(
      "database/quickstart.jsonc",
    ),
  ).map(([language, entry]) => [language, { ...entry, code: readText(`database/quickstart/${entry.code}`) }]),
);

const QUICKSTART_LANGUAGES = Object.keys(QUICKSTART);

const database: ObjectOverlay = {
  path: ["db"],
  singular: "database",
  description: "Bunny Databases",
  id: { name: "id", schema: "DatabaseId" },
  actions: [
    {
      name: "status",
      summary: "Show one database: its address and where it runs",
      target: "one",
      readOnly: true,
      handler: "databases.status",
      output: "Database",
    },
    // Deploy-only: the generated `db create` and `db update` keep the commands and tools.
    {
      name: "create",
      summary: "Create a database where its data stays near its primaries",
      target: "none",
      readOnly: false,
      fields: [
        { key: "name", type: "string", required: true, description: "Database name" },
        ...regions(true),
        {
          key: "storageRegion",
          type: "string",
          description: "Where the data is kept at rest. Default: the one nearest the first primary region",
        },
      ],
      handler: "databases.create",
      output: "Database",
    },
    {
      name: "update",
      summary: "Move a database's primaries or replicas",
      target: "one",
      readOnly: false,
      fields: regions(false),
      handler: "databases.update",
      output: "Database",
    },
    {
      name: "shell",
      summary: "Run SQL on a database: a query, a .sql file, SQL piped in, or a shell at a terminal",
      target: "one",
      // It runs whatever it's given, writes included; --dry-run prints the SQL instead.
      readOnly: false,
      fields: [
        {
          key: "execute",
          short: "e",
          type: "string",
          description:
            "SQL to run (several statements separated by ;), a .sql file here, or a dot-command such as .tables. Default: what's piped in, else a shell",
        },
        {
          key: "mode",
          short: "m",
          type: "choice",
          values: ["default", "table", "json", "csv", "markdown"],
          description:
            "How results are shown, also when piped: columns, a table with borders, or only the rows as JSON, CSV or Markdown",
        },
        {
          key: "unmask",
          type: "boolean",
          default: false,
          description: "Show columns that look sensitive (password, token, email, ...) as they are, not masked",
        },
      ],
      handler: "databases.shell",
      output: "SqlOutput",
      text: "text",
      textBy: "mode",
      needs: ["workspace", "sql"],
      byAddress: true,
      session: {
        field: "execute",
        prompt: "sql> ",
        end: ";",
        commands: ".",
        quit: [".quit", ".exit"],
        hint: "Type .help for commands, .quit to exit. A statement ends with ;",
        argument: "query",
        files: ".sql",
        set: [
          { command: ".mode", field: "mode" },
          { command: ".mask", field: "unmask", value: false, says: "Columns that look sensitive are masked." },
          { command: ".unmask", field: "unmask", value: true, says: "Columns that look sensitive are shown." },
        ],
        confirm: [
          { command: ".truncate", question: "Delete all rows from {}?", destructive: true },
          {
            command: ".count",
            question: "This reads every row of {}, which counts against your read quota. Continue?",
          },
          { command: ".size", question: "This reads every row of {}, which counts against your read quota. Continue?" },
          {
            command: ".dump",
            question: "This reads every row of {}, which counts against your read quota. Continue?",
            bare: "This reads every row of every table, which counts against your read quota. Continue?",
          },
        ],
        timing: ".timing",
        // The released CLI's files, so what's in them carries over.
        history: { file: "shell_history", clear: ".clear-history" },
        saved: {
          folder: "views",
          save: ".save",
          run: ".view",
          list: ".views",
          remove: ".unsave",
        },
      },
    },
    {
      name: "studio",
      summary: "Browse a database's tables and rows in your browser, served from this machine until Ctrl+C",
      target: "one",
      // Its page changes nothing, but its API could: the token it holds is full access.
      readOnly: false,
      destructive: true,
      warning: [
        "db studio will:",
        "  - Make a full-access token for this database that expires in 30 minutes, unless one is given or in .env.",
        "  - Hold it in this process, and serve the database's rows to a browser tab on http://localhost.",
        "  - Read more as you browse (previews, row counts, pages), which counts against your read quota.",
      ].join("\n"),
      fields: [
        { key: "port", type: "integer", default: 4488, description: "The port it's served on, on this machine only" },
        { key: "open", type: "boolean", default: true, description: "Open it in your browser" },
      ],
      handler: "databases.studio",
      output: "StudioRun",
      needs: ["browser", "studio"],
      byAddress: true,
      streams: true,
    },
    {
      name: "quickstart",
      summary: "Connect to a database from code: what to install, a snippet, and its URL and a new token for .env",
      target: "one",
      // It can mint a token.
      readOnly: false,
      fields: [
        {
          key: "language",
          flag: "lang",
          type: "choice",
          values: [...QUICKSTART_LANGUAGES],
          required: true,
          description: `The language of the snippet: ${QUICKSTART_LANGUAGES.join(", ")}`,
          ask: {
            message: "Language",
            choices: { fixed: Object.entries(QUICKSTART).map(([id, { title }]) => ({ title, value: id })) },
          },
        },
        {
          key: "newToken",
          type: "boolean",
          default: false,
          description: `Make a full-access token for ${DATABASE_ENV.token}, never printed: only saved to .env (with --save-env when not at a terminal). Skipped when .env has one for this database`,
          ask: { message: "Make a full-access token and offer it to .env?", initial: true },
        },
      ],
      // Reads .env (the Workspace port) so a project that's set up keeps its token rather than gaining another.
      handler: "databases.quickstart",
      args: { snippets: QUICKSTART, env: DATABASE_ENV },
      output: "Quickstart",
      secrets: ["token"],
      unprinted: ["token"],
      env: { [DATABASE_ENV.url]: "url", [DATABASE_ENV.token]: "token" },
      needs: ["workspace"],
    },
  ],
  deploy: {
    section: "databases",
    order: 4,
    read: "databases.status",
    document: "Database",
    create: "create",
    update: "update",
    name: "name",
    fields: [
      { key: "regions.primary", input: "primaryRegions", at: "regions.primary" },
      { key: "regions.replicas", input: "replicaRegions", at: "regions.replicas" },
      { key: "storageRegion", input: "storageRegion", at: "storageRegion" },
    ],
    outputs: { id: "id", name: "name", url: "url" },
    // A full-access token, made only when something references it.
    generated: { token: "databases.token" },
  },
};

/** Where the migration files are: bunny.jsonc can say, per database. */
const migrationsDir: FieldOverlay = {
  key: "dir",
  type: "string",
  fromLink: "migrations",
  description:
    "The migrations directory, inside this one. Default: the linked database's migrations in bunny.jsonc, else migrations (or drizzle, when only that exists)",
};

const migrationsPattern: FieldOverlay = {
  key: "pattern",
  type: "string",
  default: "*.sql",
  description: "Which files in the directory are migrations: a glob relative to it, such as */migration.sql",
};

/**
 * Migration files, applied to a database in filename order and recorded in
 * its `__bunny_migrations` table, the same table and checksums the released
 * CLI keeps, so a project can switch either way.
 */
const migrations: ObjectOverlay = {
  path: ["db", "migrations"],
  singular: "database",
  description: "SQL migration files, applied to a database in order",
  id: { name: "id", schema: "DatabaseId" },
  section: "databases",
  actions: [
    {
      name: "create",
      summary: "Create an empty, numbered migration file",
      target: "none",
      readOnly: false,
      fields: [
        {
          key: "name",
          type: "string",
          positional: true,
          required: true,
          pattern: { regex: ".*[A-Za-z0-9].*", message: "Name it with at least one letter or number" },
          description: "What it does, as the file name's end: add_users makes 0001_add_users.sql",
          ask: { message: "Migration name" },
        },
        {
          ...migrationsDir,
          description:
            "The migrations directory, inside this one. Default: the linked database's migrations in bunny.jsonc, else migrations",
        },
      ],
      handler: "databases.migrations.create",
      output: "MigrationFile",
      needs: ["workspace"],
    },
    {
      name: "list",
      summary: "Show which migrations a database has applied, which are pending, and any drift",
      target: "one",
      readOnly: true,
      fields: [migrationsDir, migrationsPattern],
      handler: "databases.migrations.list",
      output: "MigrationList",
      needs: ["workspace", "sql"],
    },
    {
      name: "apply",
      summary: "Apply a database's pending migrations, each in one transaction",
      target: "one",
      readOnly: false,
      // Schema changes aren't undone by running them again: ask, or --force.
      destructive: true,
      fields: [
        migrationsDir,
        migrationsPattern,
        {
          key: "allowDrift",
          type: "boolean",
          default: false,
          description: "Apply even though an applied migration changed, went missing, or a pending one sorts before it",
        },
      ],
      handler: "databases.migrations.apply",
      output: "MigrationRun",
      needs: ["workspace", "sql"],
    },
  ],
};

const DB = {
  name: "db",
  description: "Manage Bunny Databases",
  docs: "https://bunny.net/docs/database",
  dashboard: "/database",
};

export const overlay: ProductOverlay = {
  dashboard: { DatabaseId: "/database/{id}" },

  groups: { Database: DB, Configuration: DB, "Live Metrics": DB },

  commands: {
    listDatabasesV3: "db list",
    getDatabaseV3: "db get",
    createDatabaseV3: "db create",
    updateDatabaseV3: "db update",
    deleteDatabaseV3: "db delete",
    generateDatabaseTokenV3: "db tokens create",
    revokeDatabaseTokensV3: "db tokens revoke",
    listConfigV3: "db regions",
    getOptimalConfigV3: "db optimal-regions",
    getOptimalSingleRegionConfigV3: "db optimal-single-region",
    getLimitsV3: "db limits",
    // `db usage` as in the released CLI, which reads these statistics.
    getDatabaseStatisticsV3: "db usage",
    getDatabaseUsageV3: "db usage-summary",
    getActiveDatabasesUsageV3: "db active-usage",
    getLiveDatabasesMetricsV3: "db live-metrics",
  },

  // Every token handed out for the database stops working.
  destructive: ["db.tokens.revoke"],

  // `db tokens create` prints its token, but a `--verbose` trace (the shell making its own) never does.
  withheldFields: ["Token"],

  // Database ids look like `db_01KB…`; anything else is a name.
  idLookups: { DatabaseId: { from: "db.list", name: "Name", noun: "database", idPattern: "^db_" } },

  objects: [database, migrations],
};

import { Progress } from "@bunny.net/effect-kit";
import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { errorMessage, UserError } from "@/core/errors.ts";
import { formatKeyValue } from "@/core/format.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { fetchRegionConfig, generateToken } from "./api.ts";
import { answered, db, refuse, splitList, withChoices } from "./commands.ts";
import {
  DATABASE_MANIFEST,
  type DatabaseManifest,
  DB_NAME_MAX_LENGTH,
  ENV_DATABASE_AUTH_TOKEN,
} from "./constants.ts";
import { dbClient, resolveCredentials } from "./credentials.ts";
import { offerTokenSave } from "./env-save.ts";
import { connectForMigrations } from "./migrations/client.ts";
import { ARG_DIR } from "./migrations/constants.ts";
import {
  applyMigration,
  ensureMigrationsTable,
  resolveCreateMigrationsDir,
} from "./migrations/engine.ts";
import { groupedRegionChoices } from "./region-choices.ts";
import {
  assertNoExistingMigrations,
  type DatabaseTemplate,
  requireTemplate,
  TEMPLATE_NONE,
  templateChoices,
  writeTemplateMigration,
} from "./templates.ts";

type PossibleRegion = components["schemas"]["PossibleRegion"];

const REGION_MODES = ["auto", "single", "manual"] as const;
type RegionMode = (typeof REGION_MODES)[number];

const CDN_PROBE_URL = "https://bunny.net/index.html";

/** Discover the CDN server token by hitting a Bunny CDN edge. */
async function getCdnServerToken(): Promise<string | null> {
  try {
    const res = await fetch(CDN_PROBE_URL, { method: "HEAD" });
    return res.headers.get("server");
  } catch {
    return null;
  }
}

/** Validate a database name; returns an error message, or null when valid. */
function validateDbName(name: string): string | null {
  if (name.length > DB_NAME_MAX_LENGTH) {
    return `Database name must be ${DB_NAME_MAX_LENGTH} characters or fewer (got ${name.length}).`;
  }
  return null;
}

interface CreateArgs {
  readonly name?: string;
  readonly mode?: RegionMode;
  readonly primary?: string;
  readonly replicas?: string;
  readonly storageRegion?: string;
  readonly link?: boolean;
  readonly token?: boolean;
  readonly saveEnv?: boolean;
  readonly template?: string;
  readonly dir?: string;
}

interface Placement {
  primary: PossibleRegion[];
  replicas: PossibleRegion[];
  storage?: string;
}

/** Ask how regions should be chosen; `--mode` answers this without prompting. */
const askRegionMode = Effect.flatMap(Prompt, (prompt) =>
  answered("Region selection is required.")(
    prompt.select<RegionMode>({
      message: "Region selection:",
      choices: [
        {
          title: "Automatic",
          description:
            "Regions selected based on your location and performance needs",
          value: "auto",
        },
        {
          title: "Single region",
          description: "Deploy to a single region with no replication",
          value: "single",
        },
        {
          title: "Manual",
          description: "Select primary and replication regions",
          value: "manual",
        },
      ],
    }),
  ),
);

/**
 * `bunny db create`: name, schema template and region placement from flags
 * or prompts; then offers to link the directory, create a token and save it
 * to `.env`, each answered by its own flag.
 */
export const dbCreateLeaf = toLeaf(
  db.nativeFlow<CreateArgs>()({
    command: "create",
    describe: "Create a new database.",
    examples: [
      ["$0 db create", "Interactive — prompts for name and regions"],
      [
        "$0 db create --name my-app --primary FR,DE --replicas UK",
        "Non-interactive with explicit regions",
      ],
      [
        "$0 db create --name my-app --mode auto",
        "Let bunny pick the regions instead of asking",
      ],
      [
        "$0 db create --name my-app --template blog",
        "Start from a schema template, applied as the first migration",
      ],
      [
        "$0 db create --name my-app --primary FR --output json",
        "JSON output for scripting",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { output } = args;
        const out = yield* Output;
        const prompt = yield* Prompt;
        const interactive = yield* Effect.flatMap(Interactivity, (i) =>
          i.canPrompt(output),
        );

        if (args.primary && args.mode) {
          return yield* refuse(
            "--primary names the regions, so --mode has nothing left to choose.",
            "Drop --mode, or drop --primary and --replicas.",
          );
        }
        if (args.replicas && !args.primary) {
          return yield* refuse(
            "--replicas needs --primary to say what it replicates.",
            "Pass --primary FR --replicas UK, or drop --replicas and let --mode pick.",
          );
        }
        if (!args.primary && !args.mode && !interactive) {
          return yield* refuse(
            "No regions given and nowhere to ask.",
            "Pass --primary (and --replicas), or --mode auto to let bunny pick.",
          );
        }

        const client = yield* dbClient(args);

        // Step 1: name.
        const name =
          args.name ||
          (yield* answered("Database name is required.")(
            prompt.text({
              message: "Database name:",
              validate: (v) => validateDbName(v) ?? true,
            }),
          ));
        if (!name) return yield* refuse("Database name is required.");
        const nameError = validateDbName(name);
        if (nameError) return yield* refuse(nameError);

        // Step 2: schema. Resolved before creation, so a bad choice leaves no database behind.
        const templateArg = args.template;
        let template: DatabaseTemplate | undefined;
        if (templateArg && templateArg !== TEMPLATE_NONE) {
          template = yield* fromLegacy(() => requireTemplate(templateArg));
        } else if (!templateArg && interactive) {
          const picked = yield* answered("Schema selection is required.")(
            prompt.select({ message: "Schema:", choices: templateChoices() }),
          );
          if (picked !== TEMPLATE_NONE) {
            template = yield* fromLegacy(() => requireTemplate(picked));
          }
        }
        const migrationsDir = yield* fromLegacy(() =>
          resolveCreateMigrationsDir(args.dir),
        );
        if (template) {
          yield* fromLegacy(() => assertNoExistingMigrations(migrationsDir));
        }

        // Step 3: regions.
        const regionConfig = yield* Progress.step(
          "Fetching available regions...",
        )(fromLegacy(() => fetchRegionConfig(client)));
        const availablePrimary = regionConfig.primary_regions;
        const availableReplicas = regionConfig.replica_regions;
        const defaults = (): Placement => ({
          primary: availablePrimary.slice(0, 3).map((r) => r.id),
          replicas: availableReplicas.slice(0, 3).map((r) => r.id),
        });

        let placement: Placement;
        if (args.primary) {
          placement = {
            primary: splitList<PossibleRegion>(args.primary),
            replicas: args.replicas
              ? splitList<PossibleRegion>(args.replicas)
              : [],
          };
        } else {
          const mode = args.mode ?? (yield* askRegionMode);
          if (mode === "auto") {
            const detected = yield* Progress.step(
              "Detecting optimal regions...",
            )(
              fromLegacy(async (): Promise<Placement | "unlocated"> => {
                const cdnToken = await getCdnServerToken();
                if (!cdnToken) return "unlocated";
                const { data: optimal } = await client.GET(
                  "/v1/config/optimal",
                  { params: { query: { cdn_server_token: cdnToken } } },
                );
                if (!optimal?.primary_regions?.length) return defaults();
                return {
                  primary: optimal.primary_regions.map(
                    (r: { id: string }) => r.id as PossibleRegion,
                  ),
                  replicas:
                    optimal.replica_regions?.map(
                      (r: { id: string }) => r.id as PossibleRegion,
                    ) ?? [],
                  storage: optimal.storage_region?.id,
                };
              }),
            );
            if (detected === "unlocated") {
              yield* out.dim(
                "Could not detect location — using default regions.",
              );
              placement = defaults();
            } else {
              placement = detected;
            }
          } else if (mode === "single") {
            const optimal = yield* Progress.step("Detecting optimal region...")(
              fromLegacy(async () => {
                const cdnToken = await getCdnServerToken();
                if (!cdnToken) return undefined;
                const { data } = await client.GET("/v1/config/optimal_single", {
                  params: { query: { cdn_server_token: cdnToken } },
                });
                return data;
              }),
            );
            const preselected = optimal?.region?.id as
              | PossibleRegion
              | undefined;
            let location = preselected;
            if (interactive) {
              const choices = groupedRegionChoices(
                availablePrimary,
                preselected ? new Set([preselected]) : undefined,
              );
              location = yield* answered("Location is required.")(
                prompt.select({
                  message: "Database location:",
                  choices,
                  initial: preselected
                    ? Math.max(
                        0,
                        choices.findIndex((c) => c.value === preselected),
                      )
                    : 0,
                }),
              );
            }
            if (!location) {
              return yield* refuse(
                "Could not detect a region to deploy the database to.",
                "Pass the region explicitly, e.g. --primary FR.",
              );
            }
            placement = {
              primary: [location],
              replicas: [],
              ...(optimal?.storage_region?.id
                ? { storage: optimal.storage_region.id }
                : {}),
            };
          } else {
            if (!interactive) {
              return yield* refuse(
                "--mode manual needs a terminal to pick regions in.",
                "Pass --primary (and --replicas), or use --mode auto.",
              );
            }
            const primary = yield* prompt
              .multiselect({
                message: "Primary regions:",
                choices: groupedRegionChoices(availablePrimary),
                hint: "Space to select, Enter to confirm",
              })
              .pipe(
                Effect.catchTag("PromptUnanswered", () =>
                  Effect.succeed<ReadonlyArray<PossibleRegion>>([]),
                ),
              );
            if (primary.length === 0) {
              return yield* refuse("At least one primary region is required.");
            }
            const replicas = yield* prompt
              .multiselect({
                message: "Replication regions:",
                choices: groupedRegionChoices(availableReplicas),
                hint: "Space to select, Enter to confirm (optional)",
              })
              .pipe(
                Effect.catchTag("PromptUnanswered", () =>
                  Effect.succeed<ReadonlyArray<PossibleRegion>>([]),
                ),
              );
            placement = { primary: [...primary], replicas: [...replicas] };
          }
        }

        // Storage region: explicit override, the optimal endpoint's, or the one matching the first primary.
        let storageRegion = args.storageRegion ?? placement.storage;
        if (!storageRegion) {
          const firstPrimary = availablePrimary.find(
            (r) => r.id === placement.primary[0],
          );
          const storageRegions = regionConfig.storage_region_available;
          storageRegion =
            storageRegions.find((s) => s.group === firstPrimary?.group)?.id ??
            storageRegions[0]?.id ??
            "";
        }

        // Step 4: create, then read back the URL.
        const created = yield* Effect.scoped(
          Effect.gen(function* () {
            const progress = yield* Progress;
            const step = yield* progress.start("Creating database...");
            const { data } = yield* fromLegacy(() =>
              client.POST("/v2/databases", {
                body: {
                  name,
                  storage_region: storageRegion,
                  primary_regions: placement.primary,
                  replicas_regions: placement.replicas,
                },
              }),
            );
            const dbId = data?.db_id;
            if (!dbId) return yield* refuse("Failed to create database.");
            yield* step.relabel("Fetching database details...");
            const { data: details } = yield* fromLegacy(() =>
              client.GET("/v2/databases/{db_id}", {
                params: { path: { db_id: dbId } },
              }),
            );
            return { id: dbId, db: details?.db };
          }),
        );
        const dbName = created.db?.name ?? name;
        const dbUrl = created.db?.url;
        // Tables and hints are for humans; --output json stays machine-clean even in a terminal.
        const text = output !== "json";

        if (text) {
          const entries = [
            { key: "ID", value: created.id },
            { key: "Name", value: dbName },
          ];
          if (dbUrl) entries.push({ key: "URL", value: dbUrl });
          yield* out.success("Database created.");
          yield* out.log();
          yield* out.log(formatKeyValue(entries, output));
          yield* out.log();
        }

        // Offer to link the current directory to the new database.
        const existingLink = yield* fromLegacy(() =>
          loadManifest<DatabaseManifest>(DATABASE_MANIFEST),
        );
        const linked =
          args.link ??
          (text
            ? yield* prompt.offer({
                message: existingLink.id
                  ? `Link this directory to "${dbName}"? (replaces existing link to ${existingLink.name ?? existingLink.id})`
                  : `Link this directory to "${dbName}"?`,
              })
            : false);
        if (linked) {
          yield* fromLegacy(() =>
            saveManifest<DatabaseManifest>(DATABASE_MANIFEST, {
              id: created.id,
              name: dbName,
            }),
          );
          if (text) {
            yield* out.success(`Linked .bunny/database.json → ${created.id}.`);
            yield* out.log();
          }
        }

        // The template lands as the first migration, so the schema is versioned in the project and recorded in the journal.
        let appliedMigration: string | null = null;
        if (template) {
          const chosen = template;
          const migration = yield* fromLegacy(() =>
            writeTemplateMigration(chosen, migrationsDir),
          );
          const credentials = yield* resolveCredentials({
            databaseId: created.id,
            profile: args.profile,
            apiKey: args.apiKey,
            verbose: args.verbose,
          });
          const apply = fromLegacy(async () => {
            try {
              const migrationClient = connectForMigrations({
                url: credentials.url,
                authToken: credentials.token,
              });
              await ensureMigrationsTable(migrationClient);
              return await applyMigration(migrationClient, migration);
            } catch (err: unknown) {
              throw new UserError(
                `Could not apply ${migration.displayPath}: ${errorMessage(err)}`,
                "The database was created and the migration written. Run `bunny db migrations apply` to retry.",
              );
            }
          });
          const { statements } = yield* text
            ? Progress.step(`Applying ${migration.name}...`)(apply)
            : apply;
          appliedMigration = migration.name;
          if (text) {
            yield* out.success(
              `Applied ${migration.displayPath} (${statements} statement${statements === 1 ? "" : "s"}).`,
            );
            yield* out.log();
          }
        }

        // Offer to create an auth token.
        const wantToken =
          args.token ??
          (text
            ? yield* prompt.offer({ message: "Create an auth token?" })
            : false);

        let token: string | null = null;
        let savedToEnv = false;
        if (wantToken) {
          token =
            (yield* Progress.step("Generating token...")(
              fromLegacy(() =>
                generateToken(client, created.id, {
                  authorization: "full-access",
                  expiresAt: null,
                }),
              ),
            ))?.token ?? null;

          if (token) {
            if (text) {
              yield* out.success("Token generated.");
              yield* out.log();
              yield* out.log(
                formatKeyValue(
                  [
                    { key: "Token", value: token },
                    { key: "Access", value: "full-access" },
                    { key: "Expires", value: "never" },
                  ],
                  output,
                ),
              );
              yield* out.log();
            }
            savedToEnv = yield* offerTokenSave({
              token,
              dbUrl,
              decided: args.saveEnv ?? (text ? undefined : false),
              quiet: !text,
              message: (existing) =>
                existing
                  ? `${ENV_DATABASE_AUTH_TOKEN} already exists in ${existing} — overwrite?`
                  : "Save to .env?",
            });
          }
        } else if (text) {
          yield* out.dim(`  Get started:  bunny db quickstart ${created.id}`);
          yield* out.dim(`  Open shell:   bunny db shell ${created.id}`);
        }

        return {
          db_id: created.id,
          name: dbName,
          url: dbUrl ?? null,
          linked,
          template: template?.id ?? null,
          migration: appliedMigration,
          token,
          saved_to_env: savedToEnv,
        };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    flags: {
      name: flag.string("name", "Database name"),
      mode: withChoices(
        flag.string(
          "mode",
          "Region selection mode (skips the prompt): auto, single, or manual",
        ),
        REGION_MODES,
      ),
      primary: flag.string(
        "primary",
        "Comma-separated primary region IDs (e.g. FR or FR,DE)",
      ),
      replicas: flag.string(
        "replicas",
        "Comma-separated replica region IDs (e.g. UK,NY)",
      ),
      storageRegion: flag.string(
        "storage-region",
        "Override auto-detected storage region",
      ),
      link: flag.boolean(
        "link",
        "Link this directory to the new database (skips prompt). Use --no-link to skip without prompting.",
      ),
      token: flag.boolean(
        "token",
        "Generate a full-access auth token (skips prompt). Use --no-token to skip without prompting.",
      ),
      saveEnv: flag.boolean(
        "save-env",
        "Save BUNNY_DATABASE_URL and BUNNY_DATABASE_AUTH_TOKEN to .env (skips prompt). No effect without --token.",
      ),
      template: flag.string(
        "template",
        `Schema template to start from, e.g. blog (skips prompt). Use ${TEMPLATE_NONE} for an empty database.`,
      ),
      dir: flag.string(
        ARG_DIR,
        "Directory the template's migration is written to (default: migrations)",
      ),
    },
  },
);

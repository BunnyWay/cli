import { Progress } from "@bunny.net/effect-kit";
import chalk from "chalk";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { readEnvValue } from "@/utils/env-file.ts";
import { generateToken } from "./api.ts";
import { answered, databaseIdPositional, db, withChoices } from "./commands.ts";
import {
  ARG_DATABASE_ID,
  ENV_DATABASE_AUTH_TOKEN,
  ENV_DATABASE_URL,
} from "./constants.ts";
import { dbClient } from "./credentials.ts";
import {
  getSnippet,
  QUICKSTART_LANGUAGES,
  type QuickstartLang,
} from "./quickstart-snippets.ts";
import { resolveDbId } from "./resolve-db.ts";

interface QuickstartArgs {
  readonly databaseId?: string;
  readonly lang?: string;
  readonly url?: string;
  readonly token?: string;
}

/**
 * `bunny db quickstart`: the `.env` values, install command and a code
 * snippet for one language. With `--url` and `--token` the API is not asked;
 * otherwise a non-expiring full-access token is generated.
 */
export const dbQuickstartLeaf = toLeaf(
  db.native<QuickstartArgs>()({
    command: `quickstart [${ARG_DATABASE_ID}]`,
    describe: "Get started with a database in your project.",
    examples: [
      ["$0 db quickstart", "Interactive — prompts for language"],
      ["$0 db quickstart --lang typescript", "Non-interactive"],
      [
        "$0 db quickstart --lang go --url libsql://<ulid>-<name>.lite.bunnydb.net --token ey…",
        "Skip API lookup",
      ],
      ["$0 db quickstart --output json", "JSON output for tooling"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const lang =
          (args.lang as QuickstartLang | undefined) ??
          (yield* answered("Language selection is required.")(
            Effect.flatMap(Prompt, (prompt) =>
              prompt.select({
                message: "Language:",
                choices: QUICKSTART_LANGUAGES.map((l) => ({
                  title: l.title,
                  value: l.id,
                })),
              }),
            ),
          ));
        if (args.url && args.token) {
          return { lang, url: args.url, token: args.token, lookup: undefined };
        }
        const client = yield* dbClient(args);
        const { id } = yield* resolveDbId(client, args.databaseId);
        return {
          lang,
          url: args.url,
          token: args.token,
          lookup: { client, id },
        };
      }),
    program: ({ lang, url, token, lookup }) =>
      Effect.gen(function* () {
        const found = lookup
          ? yield* Progress.step(
              token ? "Fetching database details..." : "Generating token...",
            )(
              fromLegacy(async () => {
                const [dbResult, tokenResult] = await Promise.all([
                  lookup.client.GET("/v2/databases/{db_id}", {
                    params: { path: { db_id: lookup.id } },
                  }),
                  token
                    ? Promise.resolve(undefined)
                    : generateToken(lookup.client, lookup.id, {
                        authorization: "full-access",
                        expiresAt: null,
                      }),
                ]);
                const database = dbResult.data?.db;
                return {
                  name: database?.name,
                  url: url ?? database?.url,
                  token: token ?? tokenResult?.token,
                };
              }),
            )
          : { name: undefined, url, token };
        return yield* fromLegacy(() => {
          if (!found.url || !found.token) {
            throw new UserError(
              "Could not resolve database URL or generate token.",
            );
          }
          return {
            name: found.name,
            url: found.url,
            token: found.token,
            snippet: getSnippet(lang),
            hasUrl: !!readEnvValue(ENV_DATABASE_URL),
            hasToken: !!readEnvValue(ENV_DATABASE_AUTH_TOKEN),
          };
        });
      }),
    render: ({ name, url, token, snippet, hasUrl, hasToken }) =>
      Effect.gen(function* () {
        const out = yield* Output;
        yield* out.info(
          `Quickstart for ${name ?? "database"} (${snippet.lang})`,
        );
        yield* out.log();
        let step = 1;

        // .env variables, skipped when both are already present.
        if (!(hasUrl && hasToken)) {
          yield* out.log(chalk.bold(`  ${step}. Add to your .env`));
          yield* out.log();
          yield* out.log(chalk.gray("     # .env"));
          if (!hasUrl) yield* out.log(`     ${ENV_DATABASE_URL}=${url}`);
          if (!hasToken)
            yield* out.log(`     ${ENV_DATABASE_AUTH_TOKEN}=${token}`);
          yield* out.log();
          step++;
        }

        yield* out.log(chalk.bold(`  ${step}. Install the client`));
        yield* out.log();
        yield* out.log(`     ${chalk.gray("$")} ${snippet.install}`);
        yield* out.log();
        step++;

        yield* out.log(chalk.bold(`  ${step}. Connect`));
        yield* out.log();
        for (const line of snippet.code.split("\n")) {
          yield* out.log(`     ${line}`);
        }
        yield* out.log();
        // The token authorizes the whole database, so it must not reach a browser.
        yield* out.log(
          chalk.gray(
            "     Keep this token on the server: it grants full access to the database.",
          ),
        );
        yield* out.log();
      }),
    json: ({ name, url, token, snippet }) => ({
      name: name ?? null,
      url,
      token,
      lang: snippet.lang,
      install: snippet.install,
      code: snippet.code,
      env: {
        [ENV_DATABASE_URL]: url,
        [ENV_DATABASE_AUTH_TOKEN]: token,
      },
    }),
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      lang: withChoices(
        flag.string("lang", "Language for the code snippet", { alias: "l" }),
        QUICKSTART_LANGUAGES.map((l) => l.id),
      ),
      url: flag.string("url", "Database URL (skips API lookup)"),
      token: flag.string("token", "Auth token (skips token generation)"),
    },
  },
);

import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { generateToken } from "@/commands/db/api.ts";
import { databaseIdPositional, db } from "@/commands/db/commands.ts";
import {
  ARG_DATABASE_ID,
  ENV_DATABASE_AUTH_TOKEN,
} from "@/commands/db/constants.ts";
import { dbClient } from "@/commands/db/credentials.ts";
import { offerTokenSave } from "@/commands/db/env-save.ts";
import { noteSource, resolveDbId } from "@/commands/db/resolve-db.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { readEnvValue, removeEnvValue } from "@/utils/env-file.ts";

interface InvalidateArgs {
  readonly databaseId?: string;
  readonly force?: boolean;
  readonly regenerate?: boolean;
  readonly saveEnv?: boolean;
}

/**
 * `bunny db tokens invalidate`: revoke every token of a database, then offer
 * to drop the stale token from `.env` and to generate a replacement.
 * With `--force` nothing is asked: the stale token is removed, and a
 * replacement is made only with `--regenerate`.
 */
export const dbTokensInvalidateLeaf = toLeaf(
  db.native<InvalidateArgs>()({
    command: `invalidate [${ARG_DATABASE_ID}]`,
    describe: "Invalidate all auth tokens for a database.",
    examples: [
      ["$0 db tokens invalidate", "Interactive — prompts for confirmation"],
      ["$0 db tokens invalidate --force", "Skip all prompts"],
      [
        "$0 db tokens invalidate --force --regenerate --save-env",
        "Non-interactive with replacement",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const resolved = yield* resolveDbId(client, args.databaseId);
        yield* noteSource(
          resolved,
          resolved.name ? `${resolved.name} (${resolved.id})` : resolved.id,
        );
        const sure = yield* gateUnlessForced(
          args.force,
          `Invalidate all tokens for ${resolved.id}? This cannot be undone.`,
        );
        if (!sure) return Declined;
        return { client, databaseId: resolved.id };
      }),
    program: ({ client, databaseId }) =>
      Progress.step("Invalidating tokens...")(
        fromLegacy(async () => {
          await client.POST("/v2/databases/{db_id}/auth/revoke", {
            params: { path: { db_id: databaseId } },
          });
          return databaseId;
        }),
      ),
    render: (databaseId) =>
      Effect.flatMap(Output, (out) =>
        out.success(`All tokens invalidated for ${databaseId}.`),
      ),
    after: (databaseId, { client }, args) =>
      Effect.gen(function* () {
        const out = yield* Output;
        const prompt = yield* Prompt;

        const existing = yield* fromLegacy(() =>
          readEnvValue(ENV_DATABASE_AUTH_TOKEN),
        );
        if (existing) {
          const remove =
            args.force ||
            (yield* prompt.offer({
              message: `Remove ${ENV_DATABASE_AUTH_TOKEN} from ${existing.envPath}?`,
            }));
          if (remove) {
            yield* fromLegacy(() =>
              removeEnvValue(ENV_DATABASE_AUTH_TOKEN, existing.envPath),
            );
            yield* out.success(`Removed ${ENV_DATABASE_AUTH_TOKEN} from .env`);
          }
        }

        const create = args.force
          ? Boolean(args.regenerate)
          : yield* prompt.offer({ message: "Generate a new token?" });
        if (!create) {
          yield* out.warn(
            "All tokens have been invalidated. No valid tokens remain.",
          );
          yield* out.dim(
            `  Run 'bunny db tokens create ${databaseId}' to generate a new one.`,
          );
          return;
        }

        const { token, dbUrl } = yield* Progress.step("Generating token...")(
          fromLegacy(async () => {
            const [tokenResult, dbResult] = await Promise.all([
              generateToken(client, databaseId, {
                authorization: "full-access",
                expiresAt: null,
              }),
              client.GET("/v2/databases/{db_id}", {
                params: { path: { db_id: databaseId } },
              }),
            ]);
            return {
              token: tokenResult?.token,
              dbUrl: dbResult.data?.db?.url,
            };
          }),
        );
        if (!token) {
          yield* out.error("Failed to generate token.");
          return;
        }

        yield* out.success("Token generated.");
        yield* out.log();
        yield* out.log(
          formatKeyValue(
            [
              { key: "Token", value: token },
              { key: "Access", value: "full-access" },
              { key: "Expires", value: "never" },
            ],
            "text",
          ),
        );
        yield* out.log();

        yield* offerTokenSave({
          token,
          dbUrl,
          decided: args.saveEnv,
          envPath: existing?.envPath,
          message: () => `Save ${ENV_DATABASE_AUTH_TOKEN} to .env?`,
        });
      }),
    json: (databaseId) => ({ db_id: databaseId, invalidated: true }),
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompts", { alias: "f" }),
      regenerate: flag.boolean(
        "regenerate",
        "Generate a replacement token after invalidation",
      ),
      saveEnv: flag.boolean(
        "save-env",
        "Save the new token to .env (requires --regenerate)",
      ),
    },
  },
);

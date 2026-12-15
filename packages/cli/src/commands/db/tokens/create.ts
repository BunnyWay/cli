import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { generateToken } from "@/commands/db/api.ts";
import {
  databaseIdPositional,
  db,
  withDefault,
} from "@/commands/db/commands.ts";
import {
  ARG_DATABASE_ID,
  ENV_DATABASE_AUTH_TOKEN,
} from "@/commands/db/constants.ts";
import { dbClient } from "@/commands/db/credentials.ts";
import { offerTokenSave } from "@/commands/db/env-save.ts";
import {
  noteSource,
  resolveDbId,
  sourceNote,
} from "@/commands/db/resolve-db.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

/**
 * Parse an expiry value into an RFC 3339 date string.
 * Accepts duration shorthands (e.g. "30d", "12h", "1y") or an RFC 3339 date.
 */
function parseExpiry(value: string): string {
  const match = value.match(/^(\d+)([hdwmy])$/i);
  if (match) {
    const [, amountStr, unitStr] = match;
    const amount = parseInt(amountStr ?? "0", 10);
    const unit = unitStr?.toLowerCase();
    const date = new Date();

    switch (unit) {
      case "h":
        date.setHours(date.getHours() + amount);
        break;
      case "d":
        date.setDate(date.getDate() + amount);
        break;
      case "w":
        date.setDate(date.getDate() + amount * 7);
        break;
      case "m":
        date.setMonth(date.getMonth() + amount);
        break;
      case "y":
        date.setFullYear(date.getFullYear() + amount);
        break;
    }

    return date.toISOString();
  }

  // Try parsing as a date directly
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new UserError(
      `Invalid expiry value: "${value}"`,
      "Use a duration (e.g. 30d, 12h, 1y) or an RFC 3339 date.",
    );
  }

  return parsed.toISOString();
}

interface CreateArgs {
  readonly databaseId?: string;
  readonly readOnly?: boolean;
  readonly expiry?: string;
  readonly save?: boolean;
  readonly force?: boolean;
}

/**
 * `bunny db tokens create`: a `full-access` or `read-only` token, optionally
 * expiring, then an offer to save it (and the URL if missing) to `.env`.
 */
export const dbTokensCreateLeaf = toLeaf(
  db.native<CreateArgs>()({
    command: `create [${ARG_DATABASE_ID}]`,
    describe: "Generate an auth token for a database.",
    examples: [
      ["$0 db tokens create", "Interactive — full-access token"],
      [
        "$0 db tokens create --read-only --expiry 30d",
        "Read-only with 30-day expiry",
      ],
      ["$0 db tokens create --no-save", "Skip .env prompt"],
      ["$0 db tokens create --output json", "JSON output for scripting"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const authorization = args.readOnly
          ? ("read-only" as const)
          : ("full-access" as const);
        const given = args.expiry;
        const expiresAt = given
          ? yield* fromLegacy(() => parseExpiry(given))
          : null;
        const resolved = yield* resolveDbId(client, args.databaseId);
        const label = resolved.name
          ? `${resolved.name} (${resolved.id})`
          : resolved.id;
        yield* noteSource(resolved, label);
        return { client, resolved, label, authorization, expiresAt };
      }),
    program: ({ client, resolved, label, authorization, expiresAt }) =>
      Progress.step("Generating token...")(
        fromLegacy(async () => {
          const [tokenResult, dbResult] = await Promise.all([
            generateToken(client, resolved.id, { authorization, expiresAt }),
            client.GET("/v2/databases/{db_id}", {
              params: { path: { db_id: resolved.id } },
            }),
          ]);
          return {
            databaseId: resolved.id,
            source: resolved.source,
            label,
            authorization,
            token: tokenResult?.token,
            expiresAt: tokenResult?.expires_at ?? null,
            dbUrl: dbResult.data?.db?.url,
          };
        }),
      ),
    render: (created, { output }) =>
      Effect.gen(function* () {
        const entries = [
          { key: "Token", value: created.token ?? "" },
          { key: "Access", value: created.authorization },
        ];
        const note = sourceNote(created.source);
        if (note !== undefined) {
          entries.push({ key: "DB", value: `${created.label} (${note})` });
        }
        entries.push({ key: "Expires", value: created.expiresAt ?? "never" });

        const out = yield* Output;
        yield* out.success("Token generated.");
        yield* out.dim("  Existing tokens for this database remain valid.");
        yield* out.log();
        yield* out.log(formatKeyValue(entries, output));
        yield* out.log();
      }),
    after: (created, _, args) =>
      created.token && args.save !== false
        ? offerTokenSave({
            token: created.token,
            dbUrl: created.dbUrl,
            decided: args.force ? true : undefined,
            message: (existing) =>
              existing
                ? `${ENV_DATABASE_AUTH_TOKEN} already exists in ${existing} — overwrite?`
                : `Save ${ENV_DATABASE_AUTH_TOKEN} to .env?`,
          })
        : Effect.void,
    json: (created) => ({
      token: created.token,
      expires_at: created.expiresAt,
      db_id: created.databaseId,
      authorization: created.authorization,
    }),
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      readOnly: flag.boolean(
        "read-only",
        "Generate a read-only token (default: full access)",
      ),
      expiry: flag.string(
        "expiry",
        "Token expiry (e.g. 30d, 12h, 1y, or RFC 3339 date)",
        { alias: "e" },
      ),
      save: withDefault(
        flag.boolean(
          "save",
          "Prompt to save token to .env (use --no-save to skip)",
        ),
        true,
      ),
      force: flag.boolean("force", "Skip confirmation prompts", { alias: "f" }),
    },
  },
);

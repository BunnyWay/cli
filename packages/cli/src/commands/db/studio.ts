import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { databaseIdPositional, db, withDefault } from "./commands.ts";
import {
  ARG_DATABASE_ID,
  databaseUserAgent,
  TOKEN_TTL_MINUTES,
} from "./constants.ts";
import { resolveCredentials } from "./credentials.ts";

const DEFAULT_PORT = 4488;

interface StudioArgs {
  readonly databaseId?: string;
  readonly port?: number;
  readonly url?: string;
  readonly token?: string;
  readonly noOpen?: boolean;
  readonly dev?: boolean;
  readonly force?: boolean;
}

/** `bunny db studio`: a local web explorer for a database, after saying what it will do. */
export const dbStudioLeaf = toLeaf(
  db.nativeFlow<StudioArgs>()({
    command: `studio [${ARG_DATABASE_ID}]`,
    describe: "Open a visual database explorer in your browser.",
    examples: [
      ["$0 db studio", "Open studio (auto-detect from .env)"],
      ["$0 db studio --port 3000", "Use a custom port"],
      ["$0 db studio db_abc123", "Open studio for a specific database"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const out = yield* Output;
        yield* out.warn("db studio will:");
        yield* out.log(
          `  - Create a full-access token scoped to this database that expires in ${TOKEN_TTL_MINUTES} minutes.`,
        );
        yield* out.log(
          "  - Load that token into a browser tab running on http://localhost.",
        );
        yield* out.log(
          "  - Power the UI with additional reads (table previews, row counts, pagination),",
        );
        yield* out.log("    which counts against your read quota.");
        yield* out.log("");

        if (!(yield* gateUnlessForced(args.force, "Continue?"))) {
          yield* out.log("Cancelled.");
          return undefined;
        }

        const { connect } = yield* Effect.promise(
          () => import("@bunny.net/database-client"),
        );
        const { startStudio } = yield* Effect.promise(
          () => import("@bunny.net/database-studio"),
        );

        const { url, token } = yield* resolveCredentials({
          url: args.url,
          token: args.token,
          databaseId: args.databaseId,
          profile: args.profile,
          apiKey: args.apiKey,
          verbose: args.verbose,
        });

        const client = connect({
          url,
          authToken: token,
          headers: { "User-Agent": databaseUserAgent("db studio") },
        });

        yield* out.log("");
        yield* fromLegacy(() =>
          startStudio({
            client,
            port: args.port ?? DEFAULT_PORT,
            open: !args.noOpen,
            dev: args.dev,
            logger: {
              log: (msg: string) => Effect.runSync(out.log(msg)),
              error: (msg: string) => Effect.runSync(out.error(msg)),
            },
          }),
        );
        return undefined;
      }),
    // The studio is a server for a person; it prints no document.
    json: () => undefined,
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      port: withDefault(
        flag.number("port", "Port for the studio server"),
        DEFAULT_PORT,
      ),
      url: flag.string("url", "Database URL (skips API lookup)"),
      token: flag.string("token", "Auth token (skips token generation)"),
      noOpen: flag.boolean("no-open", "Don't automatically open the browser"),
      dev: { ...flag.boolean("dev", ""), hidden: true },
      force: flag.boolean("force", "Skip confirmation prompts", { alias: "f" }),
    },
  },
);

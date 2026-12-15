import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Effect } from "effect";
import { answered, db, refuse } from "@/commands/db/commands.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { ARG_DIR } from "./constants.ts";
import {
  discoverMigrations,
  nextSequence,
  resolveCreateMigrationsDir,
  slugify,
} from "./engine.ts";

interface CreateArgs {
  readonly name?: string;
  readonly dir?: string;
}

/**
 * `bunny db migrations create`: an empty, numbered migration file. The
 * filename (`0001_add_users_table.sql`) is the migration's identity, so the
 * prefix sets the order `apply` runs them in.
 */
export const dbMigrationsCreateLeaf = toLeaf(
  db.native<CreateArgs>()({
    command: "create [name]",
    aliases: ["new"],
    describe: "Create an empty migration file.",
    examples: [
      [
        "$0 db migrations create add_users_table",
        "Create migrations/0001_add_users_table.sql",
      ],
      ["$0 db migrations create", "Prompt for a name"],
      [
        "$0 db migrations create add_index --dir db/migrations",
        "Use a custom directory",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        if (args.name) return { name: args.name, dir: args.dir };
        const interactivity = yield* Interactivity;
        if (!(yield* interactivity.canPrompt(args.output))) {
          return yield* refuse("Migration name is required.");
        }
        const prompt = yield* Prompt;
        const name = yield* answered("Migration name is required.")(
          prompt.text({
            message: "Migration name:",
            validate: (v) =>
              /[a-z0-9]/i.test(v) ||
              "Must contain at least one letter or number",
          }),
        );
        if (!name) return yield* refuse("Migration name is required.");
        return { name, dir: args.dir };
      }),
    program: ({ name, dir: dirArg }) =>
      fromLegacy(() => {
        const dir = resolveCreateMigrationsDir(dirArg);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

        const filename = `${nextSequence(discoverMigrations(dir))}_${slugify(name)}.sql`;
        const path = join(dir, filename);
        if (existsSync(path)) {
          throw new UserError(
            `Migration already exists: ${relative(process.cwd(), path)}`,
          );
        }
        writeFileSync(path, `-- ${filename}\n`);
        return { name: filename, path: relative(process.cwd(), path) };
      }),
    render: (created) =>
      Effect.gen(function* () {
        const out = yield* Output;
        yield* out.success(`Created ${created.path}`);
        yield* out.dim("Add your SQL, then run `bunny db migrations apply`.");
      }),
    json: (created) => created,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string(
        "name",
        "Migration name, used as the filename suffix",
      ),
    },
    flags: {
      dir: flag.string(ARG_DIR, "Migrations directory (default: migrations)"),
    },
  },
);

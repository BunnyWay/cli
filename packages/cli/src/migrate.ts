/**
 * `bunny migrate`: move a project the released bunny CLI (v0.25 and earlier)
 * set up to this CLI's bunny.jsonc. The mapping is `@bunny.net/config`'s
 * `migrate`; this reads the files, says what it would do, asks, writes the
 * file and removes the `.bunny/` links it carried. The import credentials
 * that CLI saved for the person are offered as connections, in a project or
 * not (`migrate-connections.ts`).
 *
 *   bunny migrate              show, confirm, write
 *   bunny migrate --dry-run    show only
 *   bunny migrate --force      write without asking (CI, agents)
 */

import {
  CONFIG_FILE,
  LEGACY_LINKS,
  type LegacyFiles,
  type LegacyLink,
  migrate,
  writeFileSafely,
} from "@bunny.net/config";
import { Console, Effect, FileSystem, Path } from "effect";
import { Command, Flag, Prompt } from "effect/cli";
import { gate, gateable } from "./confirm.ts";
import { legacyConnections } from "./migrate-connections.ts";
import { handled, outputMode, printResult, say } from "./output.ts";

const LEGACY_DIR = ".bunny";

export const migrateCommand = Command.make(
  "migrate",
  {
    config: Flag.String("config").pipe(Flag.withDescription("Config file"), Flag.withDefault(CONFIG_FILE)),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print what it would write and remove, and change nothing"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Write without asking. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configPath = path.resolve(flags.config);
      const root = path.dirname(configPath);
      const read = (file: string) =>
        fs.readFileString(file).pipe(
          Effect.map((text): string | undefined => text),
          Effect.orElseSucceed(() => undefined),
        );

      const config = yield* read(configPath);
      const links: Record<string, string> = {};
      for (const file of Object.keys(LEGACY_LINKS) as LegacyLink[]) {
        const text = yield* read(path.join(root, LEGACY_DIR, file));
        if (text !== undefined) links[file] = text;
      }
      const legacy = yield* legacyConnections;
      const { connections } = legacy;
      const json = (yield* outputMode) === "json";
      const connectionLines = [
        ...connections.map((each) => `  + connection ${each}  (from the v0.x CLI's saved import credentials)`),
        ...legacy.notes.map((note) => `  ! ${note}`),
      ];
      const saveConnections = Effect.gen(function* () {
        if (connections.length === 0) return [];
        const question = `Save ${connections.join(", ")} on this machine, for \`bunny stream import\`?`;
        const wanted =
          flags.force ||
          (yield* Prompt.run(Prompt.Confirm({ message: question, initial: true })).pipe(
            Effect.orElseSucceed(() => false),
          ));
        if (!wanted) return [];
        yield* legacy.save;
        yield* say(`Saved ${connections.join(", ")}. The v0.x CLI's file is left as it was.`);
        return connections;
      });

      const migration = yield* migrate({
        config,
        links: links as LegacyFiles,
        directory: path.basename(root),
      }).pipe(
        Effect.catchTag("NothingToMigrate", (error) =>
          connections.length > 0
            ? Effect.succeed(undefined)
            : Effect.andThen(
                connectionLines.length > 0 ? say(connectionLines.join("\n")) : Effect.void,
                Effect.fail(error),
              ),
        ),
      );
      // Only the person's credentials to move: no project here.
      if (!migration) {
        yield* say(connectionLines.join("\n"));
        if (flags.dryRun) {
          if (json) yield* printResult({ connections, notes: legacy.notes, dryRun: true });
          else yield* Console.error("Dry run: nothing saved.");
          return;
        }
        yield* gateable("bunny migrate", flags.force);
        const saved = yield* saveConnections;
        if (json) yield* printResult({ connections: saved, notes: legacy.notes });
        return;
      }
      const removes = migration.carried.map((file) => `${LEGACY_DIR}/${file}`);
      const file = path.basename(configPath);

      const report = {
        file,
        replaced: migration.replaced,
        entries: migration.entries,
        removes,
        connections,
        notes: [...migration.notes, ...legacy.notes],
      };
      if (!json) {
        yield* Console.error(
          [
            migration.replaced
              ? `${file} is in the released CLI's format: it's written anew.`
              : `${file} gets ${migration.entries.length} entr${migration.entries.length === 1 ? "y" : "ies"}.`,
            "",
            ...migration.entries.map(
              (entry) =>
                `  + ${`${entry.section}.${entry.key}`.padEnd(24)} ${entry.id === undefined ? "no id yet" : `id ${entry.id}`}  (from ${entry.from.join(", ")})`,
            ),
            ...removes.map((each) => `  - ${each}`),
            ...(migration.notes.length ? ["", ...migration.notes.map((note) => `  ! ${note}`)] : []),
            ...(connectionLines.length ? ["", ...connectionLines] : []),
            "",
          ].join("\n"),
        );
      }

      if (flags.dryRun) {
        if (json) yield* printResult({ ...report, dryRun: true });
        else yield* Console.error(`Dry run: nothing written. ${file} would be:\n\n${migration.text}`);
        return;
      }

      yield* gateable("bunny migrate", flags.force);
      // First, and on its own: these are the person's, whatever they answer about the project.
      const saved = yield* saveConnections;
      yield* gate(
        "bunny migrate",
        `Write ${file}${removes.length ? ` and remove ${removes.length} file${removes.length === 1 ? "" : "s"} in ${LEGACY_DIR}/` : ""}?`,
        flags.force,
      );
      yield* writeFileSafely(configPath, migration.text);
      for (const each of removes) yield* fs.remove(path.join(root, each)).pipe(Effect.ignore);
      // An empty .bunny/ is the released CLI's, and nothing here reads it.
      const left = yield* fs.readDirectory(path.join(root, LEGACY_DIR)).pipe(Effect.orElseSucceed(() => undefined));
      if (left?.length === 0) yield* fs.remove(path.join(root, LEGACY_DIR)).pipe(Effect.ignore);

      if (json) yield* printResult({ ...report, connections: saved });
      else
        yield* Console.error(
          `Migrated. Check ${file} and commit it; \`bunny deploy --dry-run\` shows what it would change.`,
        );
    }).pipe(handled),
).pipe(
  Command.withDescription(
    "Move a project the released bunny CLI (v0.25 and earlier) set up to this bunny.jsonc: its app, sites and scripts blocks, and the links in .bunny/. Offers to save the import credentials that CLI kept as connections",
  ),
);

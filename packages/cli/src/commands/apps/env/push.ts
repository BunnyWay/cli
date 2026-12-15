import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { parseDotenv } from "@/core/env.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { setEnv } from "../api.ts";
import { apps, linkedApp } from "../shared.ts";
import { containerEnv, ENV_FLAGS } from "./container.ts";

interface PushArgs {
  file?: string;
  id?: string;
  container?: string;
  replace?: boolean;
  dryRun?: boolean;
}

interface Diff {
  added: string[];
  changed: string[];
  removed: string[];
}

const diffOf = (
  before: Record<string, string>,
  after: Record<string, string>,
  replace: boolean,
): Diff => {
  const diff: Diff = { added: [], changed: [], removed: [] };
  for (const key of Object.keys(after)) {
    if (!(key in before)) diff.added.push(key);
    else if (before[key] !== after[key]) diff.changed.push(key);
  }
  if (replace) {
    for (const key of Object.keys(before)) {
      if (!(key in after)) diff.removed.push(key);
    }
  }
  return diff;
};

type Pushed =
  | { readonly kind: "unchanged" }
  | ({ readonly kind: "dry" | "written" } & Diff);

export const appsEnvPushLeaf = toLeaf(
  apps.nativeFlow<PushArgs>()({
    command: "push [file]",
    describe: "Bulk-set environment variables from a .env file.",
    examples: [
      ["$0 apps env push", "Push variables from ./.env, merging with remote"],
      ["$0 apps env push .env.prod", "Push from a specific file"],
      [
        "$0 apps env push .env.prod --replace",
        "Replace the remote env with the file (drops vars not in the file)",
      ],
      ["$0 apps env push --dry-run", "Show what would change without writing"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const json = args.output === "json";
        const filePath = resolve(process.cwd(), args.file ?? ".env");
        const fileVars = yield* fromLegacy(() => {
          if (!existsSync(filePath))
            throw new UserError(`File not found: ${filePath}`);
          const parsed = parseDotenv(readFileSync(filePath, "utf-8"));
          if (Object.keys(parsed).length === 0)
            throw new UserError(`No variables found in ${filePath}.`);
          return parsed;
        });
        const appId = yield* linkedApp(args.id);
        const current = yield* Progress.step("Fetching current variables...")(
          containerEnv(appId, args.container),
        );
        const next = args.replace
          ? { ...fileVars }
          : { ...current.map, ...fileVars };
        const diff = diffOf(current.map, next, args.replace === true);

        if (
          diff.added.length + diff.changed.length + diff.removed.length ===
          0
        ) {
          if (!json)
            yield* output.info("No changes. Remote env matches the file.");
          return { kind: "unchanged" } satisfies Pushed;
        }
        if (!json) {
          yield* output.log(`From ${filePath} → container "${current.name}":`);
          for (const k of diff.added) yield* output.success(`  + ${k}`);
          for (const k of diff.changed) yield* output.info(`  ~ ${k}`);
          for (const k of diff.removed) yield* output.warn(`  - ${k}`);
        }
        if (args.dryRun) {
          if (!json) yield* output.dim("Dry run. No changes written.");
          return { kind: "dry", ...diff } satisfies Pushed;
        }
        yield* Progress.step("Updating variables...")(
          setEnv(appId, current.containerId, next),
        );
        if (!json) {
          yield* output.success(
            `${diff.added.length} added, ${diff.changed.length} updated${args.replace ? `, ${diff.removed.length} removed` : ""}.`,
          );
        }
        return { kind: "written", ...diff } satisfies Pushed;
      }),
    json: (pushed: Pushed) =>
      pushed.kind === "unchanged"
        ? { added: [], changed: [], removed: [] }
        : {
            added: pushed.added,
            changed: pushed.changed,
            removed: pushed.removed,
            ...(pushed.kind === "dry" ? { dryRun: true } : {}),
          },
    errors: {},
  }),
  {
    positionals: {
      file: positional.string(
        "file",
        "Path to the .env file (defaults to ./.env)",
      ),
    },
    flags: {
      ...ENV_FLAGS,
      replace: flag.boolean(
        "replace",
        "Replace all remote variables with the file's contents (default: merge)",
      ),
      dryRun: flag.boolean("dry-run", "Show the diff without writing"),
    },
  },
);

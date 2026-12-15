import { Effect } from "effect";
import {
  databaseIdPositional,
  db,
  refuse,
  splitList,
} from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID } from "@/commands/db/constants.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import {
  loadRegions,
  printRegionChange,
  regionRows,
  saveRegions,
} from "./shared.ts";

interface RemoveArgs {
  readonly databaseId?: string;
  readonly primary?: string;
  readonly replicas?: string;
  readonly force?: boolean;
}

/** An optional pick from the configured regions: a cancel removes nothing, as before. */
const pickRegions = (
  message: string,
  ids: ReadonlyArray<string>,
  regionNames: Map<string, string>,
) =>
  Effect.flatMap(Prompt, (prompt) =>
    prompt
      .multiselect({
        message,
        choices: ids.map((id) => ({
          title: `${regionNames.get(id) ?? id} (${id})`,
          value: id,
        })),
        hint: "Space to select, Enter to confirm (optional)",
      })
      .pipe(
        Effect.catchTag("PromptUnanswered", () =>
          Effect.succeed<ReadonlyArray<string>>([]),
        ),
      ),
  );

/** `bunny db regions remove`: remove primary or replica regions, keeping at least one primary. */
export const dbRegionsRemoveLeaf = toLeaf(
  db.native<RemoveArgs>()({
    command: `remove [${ARG_DATABASE_ID}]`,
    aliases: ["rm"],
    describe: "Remove regions from a database.",
    examples: [
      ["$0 db regions remove", "Interactive — select regions to remove"],
      [
        "$0 db regions remove --primary FR,DE",
        "Remove specific primary regions",
      ],
      ["$0 db regions remove --replicas UK", "Remove replica regions"],
      ["$0 db regions remove --primary FR --force", "Skip confirmation prompt"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const loaded = yield* loadRegions(
          args,
          "Fetching database and regions...",
        );
        const { db: database, regionNames } = loaded;

        let removePrimary: Set<string>;
        let removeReplicas: Set<string>;
        if (args.primary || args.replicas) {
          removePrimary = new Set(args.primary ? splitList(args.primary) : []);
          removeReplicas = new Set(
            args.replicas ? splitList(args.replicas) : [],
          );
        } else {
          const interactivity = yield* Interactivity;
          if (!(yield* interactivity.canPrompt(args.output))) {
            return yield* refuse(
              "No regions given and nowhere to ask.",
              "Pass --primary and/or --replicas.",
            );
          }
          removePrimary = new Set(
            database.primary_regions.length > 0
              ? yield* pickRegions(
                  "Remove primary regions:",
                  database.primary_regions,
                  regionNames,
                )
              : [],
          );
          removeReplicas = new Set(
            database.replicas_regions.length > 0
              ? yield* pickRegions(
                  "Remove replica regions:",
                  database.replicas_regions,
                  regionNames,
                )
              : [],
          );
        }

        const nothing = removePrimary.size === 0 && removeReplicas.size === 0;
        const updatedPrimary = database.primary_regions.filter(
          (id) => !removePrimary.has(id),
        );
        const updatedReplicas = database.replicas_regions.filter(
          (id) => !removeReplicas.has(id),
        );
        const plan = {
          ...loaded,
          removePrimary,
          removeReplicas,
          updatedPrimary,
          updatedReplicas,
          nothing,
        };
        if (nothing) return plan;

        if (updatedPrimary.length === 0) {
          return yield* refuse(
            "Cannot remove all primary regions.",
            "At least one primary region is required.",
          );
        }
        const out = yield* Output;
        if (
          database.replicas_regions.length > 0 &&
          updatedReplicas.length === 0
        ) {
          yield* out.warn(
            "This will remove all read replicas from your database.",
          );
        }

        const names = (ids: Set<string>) =>
          [...ids].map((id) => regionNames.get(id) ?? id).join(", ");
        const parts: string[] = [];
        if (removePrimary.size > 0)
          parts.push(`primary: ${names(removePrimary)}`);
        if (removeReplicas.size > 0)
          parts.push(`replica: ${names(removeReplicas)}`);

        const sure = yield* gateUnlessForced(
          args.force,
          `Remove regions from "${database.name}" (${parts.join("; ")})?`,
        );
        return sure ? plan : Declined;
      }),
    program: (plan) =>
      Effect.gen(function* () {
        const saved = plan.nothing
          ? undefined
          : yield* saveRegions(
              plan.client,
              plan.id,
              plan.updatedPrimary,
              plan.updatedReplicas,
            );
        const current = saved ?? {
          primary: plan.db.primary_regions,
          replicas: plan.db.replicas_regions,
        };
        return { ...plan, saved, current };
      }),
    render: (
      { regionNames, removePrimary, removeReplicas, saved },
      { output },
    ) =>
      saved === undefined
        ? Effect.flatMap(Output, (out) => out.info("No regions to remove."))
        : printRegionChange(
            "Regions removed.",
            regionRows(regionNames, removePrimary, removeReplicas),
            output,
          ),
    json: ({ id, current }) => ({
      db_id: id,
      primary_regions: current.primary,
      replicas_regions: current.replicas,
    }),
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      primary: flag.string(
        "primary",
        "Comma-separated primary region IDs to remove (e.g. FR,DE)",
      ),
      replicas: flag.string(
        "replicas",
        "Comma-separated replica region IDs to remove (e.g. UK)",
      ),
      force: flag.boolean("force", "Skip confirmation prompt"),
    },
  },
);

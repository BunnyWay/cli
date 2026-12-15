import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import { Effect } from "effect";
import {
  databaseIdPositional,
  db,
  refuse,
  splitList,
} from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID } from "@/commands/db/constants.ts";
import { groupedRegionChoices } from "@/commands/db/region-choices.ts";
import { flag } from "@/core/cli-spec/spec.ts";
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

type PossibleRegion = components["schemas"]["PossibleRegion"];

interface AddArgs {
  readonly databaseId?: string;
  readonly primary?: string;
  readonly replicas?: string;
}

/** An optional pick: a cancel adds nothing, as before. */
const pickRegions = (
  message: string,
  choices: ReturnType<typeof groupedRegionChoices>,
) =>
  Effect.flatMap(Prompt, (prompt) =>
    prompt
      .multiselect({
        message,
        choices,
        hint: "Space to select, Enter to confirm (optional)",
      })
      .pipe(
        Effect.map((picked) => [...picked]),
        Effect.catchTag("PromptUnanswered", () =>
          Effect.succeed<PossibleRegion[]>([]),
        ),
      ),
  );

/** `bunny db regions add`: add primary or replica regions, from flags or a picker of those not yet configured. */
export const dbRegionsAddLeaf = toLeaf(
  db.native<AddArgs>()({
    command: `add [${ARG_DATABASE_ID}]`,
    describe: "Add regions to a database.",
    examples: [
      ["$0 db regions add", "Interactive — select regions"],
      ["$0 db regions add --primary FR,DE", "Add primary regions"],
      ["$0 db regions add --primary FR --replicas UK", "Add both"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const loaded = yield* loadRegions(
          args,
          "Fetching database and regions...",
        );
        const { db: database, config } = loaded;

        if (args.primary || args.replicas) {
          return {
            ...loaded,
            newPrimary: args.primary
              ? splitList<PossibleRegion>(args.primary)
              : [],
            newReplicas: args.replicas
              ? splitList<PossibleRegion>(args.replicas)
              : [],
          };
        }

        const interactivity = yield* Interactivity;
        if (!(yield* interactivity.canPrompt(args.output))) {
          return yield* refuse(
            "No regions given and nowhere to ask.",
            "Pass --primary and/or --replicas.",
          );
        }
        const currentPrimary = new Set<string>(database.primary_regions);
        const currentReplicas = new Set<string>(database.replicas_regions);
        const unselectedPrimary = config.primary_regions.filter(
          (r) => !currentPrimary.has(r.id),
        );
        const unselectedReplicas = config.replica_regions.filter(
          (r) => !currentReplicas.has(r.id),
        );
        const newPrimary =
          unselectedPrimary.length > 0
            ? yield* pickRegions(
                "Add primary regions:",
                groupedRegionChoices(unselectedPrimary),
              )
            : [];
        const newReplicas =
          unselectedReplicas.length > 0
            ? yield* pickRegions(
                "Add replica regions:",
                groupedRegionChoices(unselectedReplicas),
              )
            : [];
        return { ...loaded, newPrimary, newReplicas };
      }),
    program: ({
      client,
      id,
      db: database,
      regionNames,
      newPrimary,
      newReplicas,
    }) =>
      Effect.gen(function* () {
        const saved =
          newPrimary.length === 0 && newReplicas.length === 0
            ? undefined
            : yield* saveRegions(
                client,
                id,
                [...database.primary_regions, ...newPrimary],
                [...database.replicas_regions, ...newReplicas],
              );
        const current = saved ?? {
          primary: database.primary_regions,
          replicas: database.replicas_regions,
        };
        return { id, regionNames, newPrimary, newReplicas, saved, current };
      }),
    render: ({ regionNames, newPrimary, newReplicas, saved }, { output }) =>
      saved === undefined
        ? Effect.flatMap(Output, (out) => out.info("No regions to add."))
        : printRegionChange(
            "Regions added.",
            regionRows(regionNames, newPrimary, newReplicas),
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
        "Comma-separated primary region IDs to add (e.g. FR,DE)",
      ),
      replicas: flag.string(
        "replicas",
        "Comma-separated replica region IDs to add (e.g. UK,NY)",
      ),
    },
  },
);

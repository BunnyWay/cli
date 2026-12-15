import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import { Effect } from "effect";
import {
  answered,
  databaseIdPositional,
  db,
  refuse,
  splitList,
} from "@/commands/db/commands.ts";
import { ARG_DATABASE_ID } from "@/commands/db/constants.ts";
import { groupedRegionChoices } from "@/commands/db/region-choices.ts";
import { flag } from "@/core/cli-spec/spec.ts";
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

interface UpdateArgs {
  readonly databaseId?: string;
  readonly primary?: string;
  readonly replicas?: string;
}

/** `bunny db regions update`: set the whole region list, from flags or pickers with the current regions ticked. */
export const dbRegionsUpdateLeaf = toLeaf(
  db.native<UpdateArgs>()({
    command: `update [${ARG_DATABASE_ID}]`,
    describe: "Update region configuration.",
    examples: [
      ["$0 db regions update", "Interactive — prompts for region selection"],
      ["$0 db regions update --primary FR,DE --replicas UK", "Non-interactive"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const loaded = yield* loadRegions(
          args,
          "Fetching database and regions...",
        );
        const { db: database, config } = loaded;
        const currentPrimary = new Set<string>(database.primary_regions);
        const currentReplicas = new Set<string>(database.replicas_regions);

        let newPrimary: PossibleRegion[];
        let newReplicas: PossibleRegion[];
        if (args.primary) {
          newPrimary = splitList<PossibleRegion>(args.primary);
          newReplicas = args.replicas
            ? splitList<PossibleRegion>(args.replicas)
            : [...database.replicas_regions];
        } else {
          const prompt = yield* Prompt;
          newPrimary = [
            ...(yield* answered("Cancelled.")(
              prompt.multiselect({
                message: "Primary regions:",
                choices: groupedRegionChoices(
                  config.primary_regions,
                  currentPrimary,
                ),
                hint: "Space to toggle, Enter to confirm",
              }),
            )),
          ];
          newReplicas = [
            ...(yield* answered("Cancelled.")(
              prompt.multiselect({
                message: "Replica regions:",
                choices: groupedRegionChoices(
                  config.replica_regions,
                  currentReplicas,
                ),
                hint: "Space to toggle, Enter to confirm (optional)",
              }),
            )),
          ];
        }

        if (newPrimary.length === 0) {
          return yield* refuse(
            "Cannot remove all primary regions.",
            "At least one primary region is required.",
          );
        }

        const unchanged =
          newPrimary.length === currentPrimary.size &&
          newPrimary.every((id) => currentPrimary.has(id)) &&
          newReplicas.length === currentReplicas.size &&
          newReplicas.every((id) => currentReplicas.has(id));
        return { ...loaded, newPrimary, newReplicas, unchanged };
      }),
    program: (plan) =>
      Effect.gen(function* () {
        const saved = plan.unchanged
          ? undefined
          : yield* saveRegions(
              plan.client,
              plan.id,
              plan.newPrimary,
              plan.newReplicas,
            );
        const current = saved ?? {
          primary: plan.newPrimary,
          replicas: plan.newReplicas,
        };
        return { ...plan, saved, current };
      }),
    render: ({ regionNames, newPrimary, newReplicas, saved }, { output }) =>
      saved === undefined
        ? Effect.flatMap(Output, (out) => out.info("No changes."))
        : printRegionChange(
            "Regions updated.",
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
        "Comma-separated primary region IDs (e.g. FR or FR,DE)",
      ),
      replicas: flag.string(
        "replicas",
        "Comma-separated replica region IDs (e.g. UK,NY)",
      ),
    },
  },
);

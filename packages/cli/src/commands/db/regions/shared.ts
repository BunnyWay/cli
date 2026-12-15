import { Progress } from "@bunny.net/effect-kit";
import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import { Effect } from "effect";
import { fetchDatabaseWithRegions, regionNameMap } from "@/commands/db/api.ts";
import { dbClient } from "@/commands/db/credentials.ts";
import { resolveDbId } from "@/commands/db/resolve-db.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import type { GlobalArgs } from "@/core/types.ts";

type PossibleRegion = components["schemas"]["PossibleRegion"];

/** The database the flags name, its regions, and the region catalogue, behind one step. */
export const loadRegions = (
  args: GlobalArgs & { readonly databaseId?: string },
  label: string,
) =>
  Effect.gen(function* () {
    const client = yield* dbClient(args);
    const { id } = yield* resolveDbId(client, args.databaseId);
    const { db, config } = yield* Progress.step(label)(
      fromLegacy(() => fetchDatabaseWithRegions(client, id)),
    );
    return { client, id, db, config, regionNames: regionNameMap(config) };
  });

/** Write a database's whole region set and return what the API now holds. */
export const saveRegions = (
  client: Effect.Effect.Success<ReturnType<typeof dbClient>>,
  id: string,
  primary: PossibleRegion[],
  replicas: PossibleRegion[],
) =>
  Progress.step("Updating regions...")(
    fromLegacy(async () => {
      const { data: updated } = await client.PATCH("/v2/databases/{db_id}", {
        params: { path: { db_id: id } },
        body: { primary_regions: primary, replicas_regions: replicas },
      });
      return {
        primary: updated?.db?.primary_regions ?? primary,
        replicas: updated?.db?.replicas_regions ?? replicas,
      };
    }),
  );

/** `Type | Name | ID` rows for primary then replica regions. */
export const regionRows = (
  regionNames: Map<string, string>,
  primary: Iterable<string>,
  replicas: Iterable<string>,
): string[][] => [
  ...[...primary].map((id) => ["Primary", regionNames.get(id) ?? id, id]),
  ...[...replicas].map((id) => ["Replica", regionNames.get(id) ?? id, id]),
];

/** A success line, then the regions it concerns as a table. */
export const printRegionChange = (
  message: string,
  rows: string[][],
  output: GlobalArgs["output"],
) =>
  Effect.gen(function* () {
    const out = yield* Output;
    yield* out.success(message);
    yield* out.log();
    yield* out.log(formatTable(["Type", "Name", "ID"], rows, output));
  });

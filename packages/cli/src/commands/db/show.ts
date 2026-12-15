import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatKeyValue, progressBar } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import {
  fetchDatabase,
  fetchLiveStatus,
  fetchRegionConfig,
  liveMainRegion,
  liveStatusLabel,
  regionNameMap,
} from "./api.ts";
import { databaseIdPositional, db } from "./commands.ts";
import { ARG_DATABASE_ID } from "./constants.ts";
import { dbClient } from "./credentials.ts";
import { resolveDbId } from "./resolve-db.ts";

interface ShowArgs {
  readonly databaseId?: string;
}

/** `bunny db show`: one database's URL, size, status and regions. */
export const dbShowLeaf = toLeaf(
  db.native<ShowArgs>()({
    command: `show [${ARG_DATABASE_ID}]`,
    describe: "Show database details.",
    examples: [
      ["$0 db show", "Auto-detect database from .env"],
      ["$0 db show db_01KCHBG8C5KSFGG0VRNFQ7EK7X", "Show a specific database"],
      ["$0 db show --output json", "JSON output for scripting"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const { id } = yield* resolveDbId(client, args.databaseId);
        return { client, id };
      }),
    program: ({ client, id }) =>
      Progress.step("Fetching database...")(
        fromLegacy(async () => {
          // The database lookup goes first so an unknown ID fails with its own message, not a live-status 400.
          const database = await fetchDatabase(client, id);
          const [liveMetrics, regionConfig] = await Promise.all([
            fetchLiveStatus(client, [id]),
            fetchRegionConfig(client),
          ]);
          return {
            database,
            live: liveMetrics[id],
            regionNames: regionNameMap(regionConfig),
          };
        }),
      ),
    render: ({ database, live, regionNames }, { output }) =>
      Effect.gen(function* () {
        const formatRegion = (code: string) => {
          const name = regionNames.get(code);
          return name ? `${name} (${code})` : code;
        };
        const mainCode = liveMainRegion(live);
        const replicaRegions =
          live?.state === "Live" && live.metadata.replicas.length > 0
            ? live.metadata.replicas.map(formatRegion).join(", ")
            : "None";

        const sizeBytes = database.current_size_bytes;
        const maxBytes = database.size_max_bytes;
        const sizeFraction = maxBytes > 0 ? sizeBytes / maxBytes : 0;
        const sizePercent = Math.round(sizeFraction * 100);
        const currentSize = formatBytes(sizeBytes);
        const maxSize = formatBytes(maxBytes);

        const out = yield* Output;
        yield* out.log(
          formatKeyValue(
            [
              { key: "ID", value: database.id },
              { key: "Name", value: database.name },
              { key: "URL", value: database.url },
              { key: "Status", value: liveStatusLabel(live) },
              {
                key: "Size",
                value:
                  output === "text"
                    ? `${currentSize} / ${maxSize}  ${progressBar(sizeFraction)}  ${sizePercent}%`
                    : `${currentSize} / ${maxSize} (${sizePercent}%)`,
              },
              { key: "Storage Region", value: database.storage_region },
              {
                key: "Primary Region",
                value: mainCode ? formatRegion(mainCode) : "—",
              },
              { key: "Replica Regions", value: replicaRegions },
            ],
            output,
          ),
        );
      }),
    json: ({ database, live }) => ({ ...database, live_status: live ?? null }),
    errors: {},
  }),
  { positionals: { databaseId: databaseIdPositional } },
);

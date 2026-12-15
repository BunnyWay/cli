import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import {
  fetchAllDatabases,
  fetchLiveStatus,
  fetchRegionConfig,
  liveMainRegion,
  liveStatusLabel,
  regionNameMap,
} from "./api.ts";
import { db } from "./commands.ts";
import { dbClient } from "./credentials.ts";

type LiveMetrics = Awaited<ReturnType<typeof fetchLiveStatus>>;

/** `bunny db list`: every database in the account, sorted by name. */
export const dbListLeaf = toLeaf(
  db.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List all databases.",
    examples: [
      ["$0 db list", "List all databases"],
      ["$0 db list --output json", "JSON output for scripting"],
    ],
    prepare: (args) => dbClient(args),
    program: (client) =>
      Progress.step("Fetching databases...")(
        fromLegacy(async () => {
          const all = await fetchAllDatabases(client);
          if (all.length === 0) {
            return {
              databases: all,
              live: {} as LiveMetrics,
              regionNames: new Map<string, string>(),
            };
          }
          const [live, config] = await Promise.all([
            fetchLiveStatus(
              client,
              all.map((database) => database.id),
            ),
            fetchRegionConfig(client),
          ]);
          return {
            databases: all.sort((a, b) => a.name.localeCompare(b.name)),
            live,
            regionNames: regionNameMap(config),
          };
        }),
      ),
    render: ({ databases, live, regionNames }, { output }) =>
      Effect.gen(function* () {
        const out = yield* Output;
        if (databases.length === 0) {
          yield* out.info("No databases found.");
          return;
        }
        yield* out.log(
          formatTable(
            ["ID", "Name", "Status", "Primary Region", "Size"],
            databases.map((database) => {
              const status = live[database.id];
              const regionCode = liveMainRegion(status);
              return [
                database.id,
                database.name,
                liveStatusLabel(status),
                regionCode ? (regionNames.get(regionCode) ?? regionCode) : "—",
                formatBytes(database.current_size_bytes),
              ];
            }),
            output,
          ),
        );
      }),
    json: ({ databases }) => databases,
    errors: {},
  }),
);

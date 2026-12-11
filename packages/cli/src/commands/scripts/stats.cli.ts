import { STATS_SPECS, scriptsStats } from "@/commands/scripts/stats.ts";
import { type NativeLeaf, nativeLeaf } from "@/root/native.ts";

/** `bunny scripts stats` parsed by `@effect/cli`. */
export const scriptsStatsLeaf: NativeLeaf = nativeLeaf(
  { ...scriptsStats, ...STATS_SPECS },
  (values, globals) => scriptsStats.run({ ...globals, ...values }),
);

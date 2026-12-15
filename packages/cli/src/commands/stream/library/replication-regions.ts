import { Effect } from "effect";
import { canPrompt, fromLegacy, orRefuse } from "@/commands/stream/effect.ts";
import { regionName } from "@/commands/stream/regions.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import {
  MAIN_REGION,
  parseReplicationRegions,
  REGION_CODES,
  SUGGESTED_REPLICATION_REGIONS,
} from "@/tools/stream/index.ts";

/** Replication regions from the flag, else asked for when interactive, else none. */
export const resolveReplicationRegions = (
  flag: ReadonlyArray<string> | undefined,
  output: string | undefined,
) =>
  Effect.gen(function* () {
    if (flag !== undefined)
      return yield* fromLegacy(() => parseReplicationRegions([...flag]));
    if (!(yield* canPrompt(output as never))) return [] as string[];

    const prompt = yield* Prompt;
    const cancelled = orRefuse("Creation cancelled.");
    const replicate = yield* prompt
      .confirm({
        message:
          "Replicate this library to other regions? Replicas can't be removed once added.",
      })
      .pipe(cancelled);
    if (!replicate) return [] as string[];

    const picked = yield* prompt
      .multiselect({
        message:
          "Replication regions (each adds storage cost; space to toggle):",
        choices: REGION_CODES.filter((code) => code !== MAIN_REGION).map(
          (code) => ({
            title: `${regionName(code)} (${code})`,
            value: code,
            selected: SUGGESTED_REPLICATION_REGIONS.includes(code),
          }),
        ),
      })
      .pipe(cancelled);
    return [...picked];
  });

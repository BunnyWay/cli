import { Effect } from "effect";
import { fromLegacy, spinning } from "@/commands/stream/effect.ts";
import type { ResolvedConfig } from "@/config/index.ts";
import { toolContext } from "@/core/tool-context.ts";
import { assertLanguages, streamLanguagesList } from "@/tools/stream/index.ts";

/**
 * Check transcription output languages against the live list
 * (`GET /videolibrary/languages`) before anything is saved or billed, so new
 * languages work without a CLI release. A no-op for an empty list.
 */
export const checkTranscribingLanguages = (
  config: ResolvedConfig,
  codes: readonly string[] | null | undefined,
  verbose?: boolean,
) =>
  Effect.gen(function* () {
    if (!codes?.length) return;
    const languages = yield* spinning("Checking languages...", () =>
      streamLanguagesList.invoke(toolContext(config, { verbose }), {}),
    );
    yield* fromLegacy(() => assertLanguages(codes, languages, "transcribing"));
  });

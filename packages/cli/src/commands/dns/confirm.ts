import { Effect } from "effect";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import type { OutputFormat } from "@/core/types.ts";

/** The gate before a DNS write: `--force` passes it, nobody to ask refuses it, otherwise the person answers. */
export const confirmWrite = (
  args: { readonly force?: boolean; readonly output: OutputFormat },
  message: string,
  refusal = {
    message: "Confirmation required, but stdin is not an interactive terminal.",
    hint: "Re-run with --force to skip the confirmation.",
  },
) =>
  Effect.zipRight(
    requireConfirmable(args, refusal),
    gateUnlessForced(args.force, message),
  );

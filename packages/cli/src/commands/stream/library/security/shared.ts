import type { Argv } from "yargs";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import type { SecurityUpdateResult } from "@/tools/stream/index.ts";

export function reportResult(result: SecurityUpdateResult): void {
  for (const change of result.changes) {
    if (change.status === "applied")
      logger.success(`Applied: ${change.change}.`);
    else if (change.status === "skipped")
      logger.dim(`Skipped (already in place): ${change.change}.`);
    else if (change.status === "failed")
      logger.error(
        `Failed: ${change.change} (${change.error ?? "unknown error"}).`,
      );
    else logger.warn(`Not attempted: ${change.change}.`);
  }
}

/** Print the result in either format, then fail the command if any change did not land. */
export function emitSecurityResult(
  result: SecurityUpdateResult,
  output: string | undefined,
): void {
  if (output === "json") {
    // One JSON document only: `complete: false` carries the failure, the exit code signals it.
    logger.log(JSON.stringify(result, null, 2));
    if (!result.complete) process.exitCode = 1;
    return;
  }
  reportResult(result);
  if (!result.complete) {
    throw new UserError(
      `Some security changes for video library ${result.library} did not land.`,
      "Fix the failed change and re-run the same command; changes already in place are skipped.",
    );
  }
}

export function libraryPositional<T>(yargs: Argv<T>) {
  return yargs.positional("library", {
    type: "string",
    describe: "Video library name or ID (defaults to the linked library)",
  });
}

export function forceOption<T>(yargs: Argv<T>) {
  return yargs.option("force", {
    alias: "f",
    type: "boolean",
    default: false,
    describe: "Skip the confirmation prompt",
  });
}

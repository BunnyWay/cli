import { profileExists } from "@/config/index.ts";
import { unauthorizedError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs } from "@/core/types.ts";

/** Print a thrown error the way every command does, under `--output json` too, and exit 1 for user and API errors, 2 otherwise. */
export function reportError(err: any, args: GlobalArgs): never {
  const isUser = err?.isUserError;
  const isApi = err?.name === "ApiError";
  // bunny.net answers 403 for a key it rejects, so both statuses get the credential hint.
  const rejected =
    isApi && (err.status === 401 || err.status === 403)
      ? unauthorizedError({
          ...args,
          hasProfile: profileExists(args.profile),
        })
      : undefined;
  // A 403 also covers a valid key without permission, so keep the API's own wording there.
  const message =
    (err.status === 401 ? rejected?.message : undefined) ??
    err?.message ??
    "An unexpected error occurred.";
  const hint = rejected?.hint ?? err?.hint;

  if (args.output === "json") {
    const payload: Record<string, unknown> = { error: message };
    if (isUser && hint) payload.hint = hint;
    if (isApi) {
      payload.status = err.status;
      if (err.field) payload.field = err.field;
      if (err.validationErrors?.length)
        payload.validationErrors = err.validationErrors;
    }
    console.log(JSON.stringify(payload));
    process.exit(isUser ? 1 : 2);
  }

  logger.error(isUser ? message : "An unexpected error occurred.");
  if (isUser) {
    for (const ve of err.validationErrors ?? []) {
      logger.dim(`  ${ve.field ?? "unknown"}: ${ve.message}`);
    }
    if (hint) logger.dim(hint);
  } else if (args.verbose) {
    console.error(err);
  }
  process.exit(isUser ? 1 : 2);
}

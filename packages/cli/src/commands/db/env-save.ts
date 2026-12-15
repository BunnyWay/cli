import { Effect } from "effect";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { readEnvValue, writeEnvValue } from "@/utils/env-file.ts";
import { ENV_DATABASE_AUTH_TOKEN, ENV_DATABASE_URL } from "./constants.ts";

export interface TokenSave {
  readonly token: string;
  /** Written alongside the token when `.env` has no URL yet. */
  readonly dbUrl: string | undefined;
  /** A flag's answer; the question is asked only when this is `undefined`. */
  readonly decided?: boolean;
  /** The question, given the `.env` already holding a token, if any. */
  readonly message: (existingPath: string | undefined) => string;
  /** The `.env` to write to; defaults to the one already holding a token. */
  readonly envPath?: string;
  /** Write without printing, for JSON output. */
  readonly quiet?: boolean;
}

/** Offer to save a token (and the URL when missing) to `.env`; `true` when it was written. */
export const offerTokenSave = (save: TokenSave) =>
  Effect.gen(function* () {
    const existing = yield* fromLegacy(() =>
      readEnvValue(ENV_DATABASE_AUTH_TOKEN),
    );
    const write =
      save.decided ??
      (yield* Effect.flatMap(Prompt, (prompt) =>
        prompt.offer({ message: save.message(existing?.envPath) }),
      ));
    if (!write) return false;

    const envPath = save.envPath ?? existing?.envPath;
    const withUrl = yield* fromLegacy(() => {
      writeEnvValue(ENV_DATABASE_AUTH_TOKEN, save.token, envPath);
      if (save.dbUrl && !readEnvValue(ENV_DATABASE_URL)) {
        writeEnvValue(ENV_DATABASE_URL, save.dbUrl, envPath);
        return true;
      }
      return false;
    });
    if (!save.quiet) {
      const out = yield* Output;
      yield* out.success(
        withUrl
          ? `Saved ${ENV_DATABASE_URL} and ${ENV_DATABASE_AUTH_TOKEN} to .env`
          : `Saved ${ENV_DATABASE_AUTH_TOKEN} to .env`,
      );
    }
    return true;
  });

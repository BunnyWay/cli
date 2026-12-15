import chalk from "chalk";
import { Effect, Redacted } from "effect";
import { refuse } from "@/commands/auth/shared.ts";
import { setProfile } from "@/config/index.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";

/** Save an API key to a profile: the one given, or one typed at a masked prompt. */
export const saveKey = (profile: string, given: string | undefined) =>
  Effect.gen(function* () {
    const output = yield* Output;
    let apiKey = given;
    if (!apiKey) {
      yield* output.log(
        "The API key for your bunny.net account. It can be obtained at " +
          chalk.underline("https://dash.bunny.net/account/api-key"),
      );
      yield* output.log();
      apiKey = Redacted.value(
        yield* (yield* Prompt).password({ message: "API key:" }),
      );
    }
    if (!apiKey) return yield* refuse("API key is required.");
    setProfile(profile, apiKey);
    yield* output.success(`Profile "${profile}" saved.`);
    return { profile, saved: true };
  });

/**
 * Flags every command takes. They're parsed once for the whole tree and
 * reach handlers through the Effect context, so no command declares them.
 */
import { Effect, Option } from "effect";
import { Flag, GlobalFlag } from "effect/cli";

/** `--output json|text`. Left out: text in a terminal, JSON when piped. */
export const OutputSetting = GlobalFlag.Setting("output")({
  flag: Flag.Literals("output", ["json", "text"] as const).pipe(
    Flag.withDescription("Output format. Default: text in a terminal, JSON when piped"),
    Flag.optional,
  ),
});

/** `--profile <name>`: a profile in the bunny CLI's config file. */
export const ProfileSetting = GlobalFlag.Setting("profile")({
  flag: Flag.String("profile").pipe(
    Flag.withDescription("Profile from ~/.config/bunnynet.json (default: default)"),
    Flag.optional,
  ),
});

/** `--api-key <key>`: wins over the environment and every profile. */
export const ApiKeySetting = GlobalFlag.Setting("api-key")({
  flag: Flag.Redacted("api-key").pipe(
    Flag.withDescription("API key for this run. Overrides BUNNYNET_API_KEY and --profile"),
    Flag.optional,
  ),
});

/** `--verbose`: every request and response, secrets withheld, on stderr. */
export const VerboseSetting = GlobalFlag.Setting("verbose")({
  flag: Flag.Boolean("verbose").pipe(
    Flag.withDescription("Trace API requests on stderr, with secrets withheld"),
    Flag.withDefault(false),
  ),
});

/** `--timeout <seconds>`: how long each request may take to answer. Wins over BUNNYNET_TIMEOUT. */
export const TimeoutSetting = GlobalFlag.Setting("timeout")({
  flag: Flag.Finite("timeout").pipe(
    Flag.withDescription(
      "Seconds each API request may take to answer, 0 for no limit (default: 60, or BUNNYNET_TIMEOUT)",
    ),
    Flag.optional,
  ),
});

export const globalFlags = [OutputSetting, ProfileSetting, ApiKeySetting, VerboseSetting, TimeoutSetting] as const;

// Read through these, not the settings directly: a fallback prompt runs while
// flags are still being parsed, before the settings are in context.
const optionalSetting = <A>(value: Effect.Effect<Option.Option<Option.Option<A>>>) => Effect.map(value, Option.flatten);

export const outputFlag = optionalSetting(Effect.serviceOption(OutputSetting));
export const profileFlag = optionalSetting(Effect.serviceOption(ProfileSetting));
export const apiKeyFlag = optionalSetting(Effect.serviceOption(ApiKeySetting));
export const timeoutFlag = optionalSetting(Effect.serviceOption(TimeoutSetting));
export const verboseFlag = Effect.map(
  Effect.serviceOption(VerboseSetting),
  Option.getOrElse(() => false),
);

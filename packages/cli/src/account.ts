/**
 * Commands about this machine's credentials rather than an API resource:
 *
 *   bunny login                      a key from the browser (or pasted), saved as a profile
 *   bunny logout                     forget the selected profile
 *   bunny whoami                     which key this run uses, checked against the API
 *   bunny config init                save a pasted key (or --api-key) as a profile, no browser
 *   bunny config show                the profile, key (masked), API URL and file in use
 *   bunny config profile list        every saved profile
 *   bunny config profile create <p>  save a pasted key (or --api-key) as profile <p>
 *   bunny config profile remove <p>  forget one
 *   bunny config set api-url <url>   point the selected profile at another API host
 *   bunny config unset api-url
 *
 * Profiles live in the current bunny CLI's file (`config-file.ts`), so either
 * CLI can use a profile the other saved. The profile is chosen per run, with
 * `--profile` or `BUNNYNET_PROFILE`; there's no "current profile" saved in the
 * file, because the two CLIs would then disagree about which account a
 * command acts on.
 *
 * Keys are `Redacted` and never printed: output shows `maskKey`'s form.
 */
import { read } from "@bunny.net/catalogue";
import { Data, Effect, Option, Redacted } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { withCredential, withLocalEffects } from "./api.ts";
import {
  checkProfileName,
  maskKey,
  openForWrite,
  optionalEnv,
  type Profile,
  ProfileNotFound,
  readProfiles,
  saveProfiles,
  selectedProfile,
} from "./config-file.ts";
import { gate } from "./confirm.ts";
import { type Credential, resolveCredential } from "./credentials.ts";
import { askKey, keyHint, obtainKey } from "./login.ts";
import { handled, printResult, say } from "./output.ts";
import { apiKeyFlag } from "./settings.ts";
import { offerSkill } from "./skills.ts";

export class KeyRejected extends Data.TaggedError("KeyRejected")<{ readonly hint: string }> {
  override get message() {
    return "bunny.net rejected that API key";
  }
}

const force = Flag.Boolean("force").pipe(
  Flag.withDescription("Don't ask for confirmation. Required without a terminal or with --output json."),
  Flag.withDefault(false),
);

const statusOf = (error: { readonly _tag: string }) =>
  error._tag === "ApiRejected" ? (error as { readonly status?: unknown }).status : undefined;

/**
 * Which of the account's keys this is, read with `api-keys list` (the specs
 * have no "current user" read). The list's `Key` is a secret field, so it's
 * withheld from `--verbose` and agents; it's only compared here. A 403 means
 * the key works but may not list keys, so there's nothing more to say.
 */
const identify = (apiKey: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const page = yield* read("api-keys.list", { params: { perPage: 1000 } });
    const match = page.Items?.find((item) => item.Key === Redacted.value(apiKey));

    return match ? { keyId: match.Id, roles: match.Roles ?? [] } : {};
  }).pipe(
    Effect.catchIf(
      (error) => statusOf(error) === 403,
      () => Effect.succeed({}),
    ),
  );

/** A 401 means the key is wrong; anything else is passed on. */
const rejectedAs = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (error) => statusOf(error) === 401,
    () => Effect.flatMap(keyHint, (hint) => Effect.fail(new KeyRejected({ hint }))),
  );

/**
 * Save a key as a profile: `--api-key`, else `obtain`'s. It asks before
 * replacing a profile (or takes `--force`), and checks the key first, so a
 * mistyped one never lands in the file. Only a refusal stops it; an API that
 * can't be reached saves it unverified.
 */
const saveProfile = <E, R>(
  command: string,
  profile: string,
  force: boolean,
  obtain: Effect.Effect<Redacted.Redacted<string>, E, R>,
) =>
  Effect.gen(function* () {
    yield* checkProfileName(profile);
    const config = yield* openForWrite;
    const existing = config.profiles[profile];
    if (existing) {
      yield* gate(command, `Profile "${profile}" already exists. Replace its key?`, force);
    }

    const given = yield* apiKeyFlag;
    const apiKey = Option.isSome(given) ? given.value : yield* obtain;

    const baseUrl = (yield* optionalEnv("BUNNYNET_API_URL")) ?? existing?.api_url;
    const credential: Credential = { apiKey, source: "the new key", ...(baseUrl ? { baseUrl } : {}) };
    const identity = yield* rejectedAs(withCredential(credential, identify(apiKey))).pipe(
      Effect.map((found) => ({ verified: true, ...found })),
      Effect.catchIf(
        (error) => error._tag !== "KeyRejected",
        (error) =>
          say(`Couldn't check the key (${error.message}); saving it anyway.`).pipe(Effect.as({ verified: false })),
      ),
    );

    const saved: Profile = { ...existing, api_key: Redacted.value(apiKey) };
    yield* saveProfiles(config, { ...config.profiles, [profile]: saved });

    if (yield* optionalEnv("BUNNYNET_API_KEY")) {
      yield* say("BUNNYNET_API_KEY is set, and wins over profiles until you unset it.");
    }

    return { profile, file: config.file, ...identity };
  });

const installSkill = Flag.Boolean("install-skill").pipe(
  Flag.withDescription(
    "Install the bunny agent skill for every project after logging in (--no-install-skill: don't offer it)",
  ),
  Flag.optional,
);

const loginCommand = Command.make("login", { force, installSkill }, (flags) =>
  Effect.gen(function* () {
    const { profile } = yield* selectedProfile;
    const document = yield* saveProfile("bunny login", profile, flags.force, withLocalEffects(obtainKey));
    yield* printResult(document);
    yield* offerSkill(flags.installSkill);
  }).pipe(handled),
).pipe(
  Command.withDescription(
    "Log in through the browser and save the key as a profile (--profile, default: default). With --api-key, save that key instead.",
  ),
  Command.withShortDescription("Log in and save the key as a profile"),
);

const initCommand = Command.make("init", { force }, (flags) =>
  Effect.gen(function* () {
    const { profile } = yield* selectedProfile;
    return yield* printResult(yield* saveProfile("bunny config init", profile, flags.force, askKey));
  }).pipe(handled),
).pipe(
  Command.withDescription(
    "Save an API key as a profile without the browser: pasted at a terminal, or --api-key (--profile, default: default)",
  ),
);

const createCommand = Command.make(
  "create",
  { name: Argument.String("name").pipe(Argument.withDescription("The new profile's name")), force },
  ({ name, force }) =>
    Effect.gen(function* () {
      return yield* printResult(yield* saveProfile(`bunny config profile create ${name}`, name, force, askKey));
    }).pipe(handled),
).pipe(
  Command.withAlias("add"),
  Command.withDescription("Save an API key as a new profile: pasted at a terminal, or --api-key"),
);

/** The profiles file, opened to change `profile`, which must be in it. */
const openWithProfile = (profile: string) =>
  Effect.gen(function* () {
    const config = yield* openForWrite;
    const entry = config.profiles[profile];
    if (!entry) {
      return yield* new ProfileNotFound({ profile, available: Object.keys(config.profiles), file: config.file });
    }
    return { config, entry };
  });

const logoutCommand = Command.make("logout", { force }, (flags) =>
  Effect.gen(function* () {
    const { profile } = yield* selectedProfile;
    const { config } = yield* openWithProfile(profile);
    const { [profile]: _removed, ...rest } = config.profiles;
    if (Object.keys(rest).length === 0) {
      yield* gate(
        "bunny logout",
        `Remove profile "${profile}"? It's the last one, so you'll need to log in again.`,
        flags.force,
      );
    }
    yield* saveProfiles(config, rest);

    return yield* printResult({ profile, removed: true });
  }).pipe(handled),
).pipe(Command.withDescription("Forget the selected profile's key (--profile, default: default)"));

/** Where this run's key comes from, without calling the API. */
const describeCredential = (credential: Credential) => ({
  ...(credential.profile ? { profile: credential.profile } : {}),
  source: credential.source,
  key: maskKey(credential.apiKey),
  ...(credential.baseUrl ? { apiUrl: credential.baseUrl } : {}),
});

const whoamiCommand = Command.make("whoami", {}, () =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential();
    const identity = yield* rejectedAs(withCredential(credential, identify(credential.apiKey)));

    return yield* printResult({ ...describeCredential(credential), ...identity });
  }).pipe(handled),
).pipe(Command.withDescription("Show which API key this run uses and check it works"));

const showCommand = Command.make("show", {}, () =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential().pipe(Effect.catchTag("NotLoggedIn", () => Effect.succeed(undefined)));
    const { profile } = yield* selectedProfile;
    const file = (yield* readProfiles)?.file;
    if (!credential) return yield* printResult({ profile, key: "(none)", ...(file ? { file } : {}) });

    return yield* printResult({ ...describeCredential(credential), ...(file ? { file } : {}) });
  }).pipe(handled),
).pipe(Command.withDescription("Show the profile, API key (masked), API URL and config file this run uses"));

const listCommand = Command.make("list", {}, () =>
  Effect.gen(function* () {
    const { profile } = yield* selectedProfile;
    const profiles = (yield* readProfiles)?.profiles ?? {};

    return yield* printResult(
      Object.entries(profiles).map(([name, entry]) => ({
        name,
        key: maskKey(entry.api_key),
        selected: name === profile,
        ...(entry.api_url ? { apiUrl: entry.api_url } : {}),
      })),
    );
  }).pipe(handled),
).pipe(Command.withDescription("List saved profiles, keys masked"));

const removeCommand = Command.make(
  "remove",
  { name: Argument.String("name").pipe(Argument.withDescription("Profile to remove")), force },
  ({ name, force }) =>
    Effect.gen(function* () {
      const { config } = yield* openWithProfile(name);
      yield* gate(`bunny config profile remove ${name}`, `Remove profile "${name}" and its API key?`, force);
      const { [name]: _removed, ...rest } = config.profiles;
      yield* saveProfiles(config, rest);

      return yield* printResult({ profile: name, removed: true });
    }).pipe(handled),
).pipe(Command.withAlias("rm"), Command.withDescription("Forget a saved profile and its key"));

export class InvalidApiUrl extends Data.TaggedError("InvalidApiUrl")<{ readonly url: string }> {
  override get message() {
    return `"${this.url}" isn't an http(s) URL`;
  }
  get hint() {
    return "For example https://api.bunny.net";
  }
}

const SETTINGS = ["api-url"] as const;

/** Change the selected profile, which must exist (log in first). */
const editProfile = (change: (profile: Profile) => Profile) =>
  Effect.gen(function* () {
    const { profile } = yield* selectedProfile;
    const { config, entry } = yield* openWithProfile(profile);
    yield* saveProfiles(config, { ...config.profiles, [profile]: change(entry) });

    return profile;
  });

const setCommand = Command.make(
  "set",
  {
    setting: Argument.Literals("setting", SETTINGS).pipe(Argument.withDescription("api-url: the API host")),
    value: Argument.String("value"),
  },
  ({ value }) =>
    Effect.gen(function* () {
      const url = URL.canParse(value) ? new URL(value) : undefined;
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
        return yield* new InvalidApiUrl({ url: value });
      }
      const apiUrl = value.replace(/\/+$/, "");
      const profile = yield* editProfile((entry) => ({ ...entry, api_url: apiUrl }));

      return yield* printResult({ profile, apiUrl });
    }).pipe(handled),
).pipe(Command.withDescription("Change a setting of the selected profile (--profile, default: default)"));

const unsetCommand = Command.make(
  "unset",
  {
    setting: Argument.Literals("setting", SETTINGS).pipe(Argument.withDescription("api-url: back to the default host")),
  },
  () =>
    Effect.gen(function* () {
      const profile = yield* editProfile(({ api_url: _apiUrl, ...entry }) => entry);

      return yield* printResult({ profile, apiUrl: null });
    }).pipe(handled),
).pipe(Command.withDescription("Reset a setting of the selected profile to its default"));

const configCommand = Command.make("config").pipe(
  Command.withDescription("Profiles and settings in ~/.config/bunnynet.json, shared with the current bunny CLI"),
  Command.withSubcommands([
    initCommand,
    showCommand,
    Command.make("profile").pipe(
      Command.withDescription("Saved profiles"),
      Command.withSubcommands([listCommand, createCommand, removeCommand]),
    ),
    setCommand,
    unsetCommand,
  ]),
);

export const accountCommands = [loginCommand, logoutCommand, whoamiCommand, configCommand] as const;

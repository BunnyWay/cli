/**
 * The file profiles live in, shared with the current bunny CLI so a profile
 * saved by either one works in the other:
 *
 *   { "profiles": { "default": { "api_key": "…", "api_url": "…" } } }
 *
 * The first of these that exists is the one read and written:
 * `$XDG_CONFIG_HOME/bunnynet.json`, `~/.config/bunnynet.json`,
 * `~/.bunnynet.json`, `/etc/bunnynet.json`. With none, a write creates the
 * first. `/etc/bunnynet.json` is only ever read: a write goes to the user's
 * own file instead.
 *
 * Writes keep every key this CLI doesn't know (the current CLI's `sandboxes`,
 * `log_level`) as they are, go through `writeFileSafely` (atomic, no symlink
 * out of the folder) and leave the file `0600`, since it holds keys.
 */
import { writeFileSafely } from "@bunny.net/config";
import { Config, Data, Effect, FileSystem, Option, Path, Redacted, Schema } from "effect";
import { profileFlag } from "./settings.ts";

const SYSTEM_FILE = "/etc/bunnynet.json";

const Profile = Schema.Struct({ api_key: Schema.String, api_url: Schema.optional(Schema.String) });
export type Profile = typeof Profile.Type;

const Profiles = Schema.Record(Schema.String, Profile);
const ConfigFile = Schema.Struct({ profiles: Schema.optional(Profiles) });

export class ConfigFileInvalid extends Data.TaggedError("ConfigFileInvalid")<{ readonly file: string }> {
  override get message() {
    return `${this.file} isn't a config file this CLI can read`;
  }
  get hint() {
    return "Fix the JSON by hand, or move the file away and log in again. Nothing was changed.";
  }
}

export class InvalidProfileName extends Data.TaggedError("InvalidProfileName")<{ readonly profile: string }> {
  override get message() {
    return `"${this.profile}" can't be a profile name`;
  }
  get hint() {
    return "Use letters, digits, dots, dashes and underscores.";
  }
}

export class ProfileNotFound extends Data.TaggedError("ProfileNotFound")<{
  readonly profile: string;
  readonly available: ReadonlyArray<string>;
  readonly file?: string;
}> {
  override get message() {
    return `Profile "${this.profile}" not found${this.file ? ` in ${this.file}` : ""}`;
  }
  get hint() {
    return this.available.length > 0
      ? `Profiles: ${this.available.join(", ")}. \`bunny login --profile ${this.profile}\` adds it.`
      : "No profiles saved yet. Run `bunny login`, or pass --api-key.";
  }
}

export const optionalEnv = (name: string): Effect.Effect<string | undefined> =>
  Config.option(Config.String(name)).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

/** The profile this run means: `--profile`, else `BUNNYNET_PROFILE`, else `default`. */
export const selectedProfile = Effect.gen(function* () {
  const named = Option.getOrUndefined(yield* profileFlag) ?? (yield* optionalEnv("BUNNYNET_PROFILE"));

  return { profile: named ?? "default", named: named !== undefined };
});

/** A profile name that's safe as a JSON key and on a command line. */
export const checkProfileName = (profile: string) =>
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(profile) ? Effect.void : Effect.fail(new InvalidProfileName({ profile }));

/** The config files, in the order they're looked for. */
export const configCandidates = Effect.gen(function* () {
  const path = yield* Path.Path;
  const xdg = yield* optionalEnv("XDG_CONFIG_HOME");
  const home = yield* optionalEnv("HOME");

  return [
    ...(xdg ? [path.join(xdg, "bunnynet.json")] : []),
    ...(home ? [path.join(home, ".config", "bunnynet.json"), path.join(home, ".bunnynet.json")] : []),
    SYSTEM_FILE,
  ];
});

const exists = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.exists(file).pipe(Effect.orElseSucceed(() => false)));

const firstExisting = Effect.gen(function* () {
  for (const file of yield* configCandidates) {
    if (yield* exists(file)) return file;
  }

  return undefined;
});

const parse = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file);
    const document = yield* Effect.try(() => JSON.parse(text) as unknown);
    if (typeof document !== "object" || document === null || Array.isArray(document)) {
      return yield* Effect.fail(new ConfigFileInvalid({ file }));
    }
    const { profiles } = yield* Schema.decodeUnknownEffect(ConfigFile)(document);

    return { document: document as Record<string, unknown>, profiles: profiles ?? {} };
  }).pipe(Effect.mapError(() => new ConfigFileInvalid({ file })));

/**
 * The profiles for reading credentials: the first file that exists. A file
 * that can't be read or parsed counts as no profiles, as in the current CLI.
 */
export const readProfiles = Effect.gen(function* () {
  const file = yield* firstExisting;
  if (!file) return undefined;
  const parsed = yield* parse(file).pipe(Effect.option);

  return { file, profiles: Option.isSome(parsed) ? parsed.value.profiles : {} };
});

export interface Editable {
  /** The file a save writes. */
  readonly file: string;
  readonly profiles: Readonly<Record<string, Profile>>;
  /** Everything else in the file, kept as it is. */
  readonly document: Readonly<Record<string, unknown>>;
}

/**
 * The file to change and what's in it. Unlike `readProfiles`, a file that
 * can't be parsed is an error: writing over it would lose what it holds.
 */
export const openForWrite = Effect.gen(function* () {
  const found = yield* firstExisting;
  const file = found && found !== SYSTEM_FILE ? found : (yield* configCandidates)[0];
  if (!file || file === SYSTEM_FILE) {
    return yield* Effect.fail(new ConfigFileInvalid({ file: "$HOME/.config/bunnynet.json (HOME isn't set)" }));
  }
  if (!(yield* exists(file))) return { file, profiles: {}, document: {} } satisfies Editable;
  const { document, profiles } = yield* parse(file);

  return { file, profiles, document } satisfies Editable;
});

/** Write the profiles back, keeping the rest of the file. */
export const saveProfiles = (editable: Editable, profiles: Readonly<Record<string, Profile>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.dirname(editable.file);
    if (!(yield* exists(directory))) yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const content = `${JSON.stringify({ ...editable.document, profiles }, null, 2)}\n`;

    return yield* writeFileSafely(editable.file, content, { mode: 0o600, exactMode: true });
  });

/** Enough of a key to tell two apart, never enough to use: `a1b2…z9y8`. */
export const maskKey = (key: Redacted.Redacted<string> | string) => {
  const value = typeof key === "string" ? key : Redacted.value(key);

  return value.length >= 16 ? `${value.slice(0, 4)}…${value.slice(-4)}` : "••••";
};

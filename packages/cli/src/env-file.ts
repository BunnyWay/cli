/** Write variables into `.env` in the working directory, keeping every other line as it was. */
import { writeFileSafely } from "@bunny.net/config";
import { dotenvKey, parseDotenv, setDotenv } from "@bunny.net/domain";
import { Effect, FileSystem } from "effect";

const ENV_PATH = ".env";

/** Keys from `wanted` that `.env` already sets, so the caller can ask before overwriting. */
export const existingKeys = (wanted: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(ENV_PATH).pipe(Effect.orElseSucceed(() => ""));
    const present = new Set(text.split(/\r?\n/).map(dotenvKey));

    return wanted.filter((key) => present.has(key));
  });

/**
 * Set `values` in `.env`. A new file is readable by you only (0600). When
 * `secret` is set, an existing file is made so too, and `previousMode` says
 * what it was if that changed it.
 */
export const writeEnv = (
  values: ReadonlyArray<readonly [string, string]>,
  options: { readonly secret?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(ENV_PATH).pipe(Effect.orElseSucceed(() => ""));
    const updated = setDotenv(text, values);
    const written = yield* writeFileSafely(ENV_PATH, updated.text, {
      mode: 0o600,
      root: ".",
      exactMode: options.secret === true,
    });

    return { path: ENV_PATH, ...(written.previousMode === undefined ? {} : { previousMode: written.previousMode }) };
  });

/** Parse a dotenv file: `KEY=value`, optional `export`, quotes, `#` comments. A missing file is empty. */
export const readEnvFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

    return Object.fromEntries(parseDotenv(text).entries.map((entry) => [entry.key, entry.value])) as Record<
      string,
      string
    >;
  });

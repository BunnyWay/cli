import { existsSync } from "node:fs";
import { EnvFileMalformed, type EnvFileService } from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { findEnvFile, parseEnvFile } from "@/utils/env-file.ts";

/** `EnvFile` over the CLI's dotenv parser, the one every command family reads `.env` with. */
export const liveEnvFile = (
  find: () => string | undefined = findEnvFile,
): EnvFileService => ({
  find: () => Effect.sync(() => Option.fromNullable(find())),
  read: (path) =>
    Effect.suspend(() => {
      if (!existsSync(path)) return Effect.succeed(Option.none());
      const { entries, unterminated } = parseEnvFile(path);
      return unterminated.length > 0
        ? Effect.fail(new EnvFileMalformed({ path, unterminated }))
        : Effect.succeed(Option.some(entries));
    }),
});

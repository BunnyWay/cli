import { Effect } from "effect";
import {
  confirmUnlessForced,
  fromLegacy,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { resolveLibraryInteractive } from "@/commands/stream/interactive.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue, maskSecret } from "@/core/format.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { streamLibrariesRotateKey } from "@/tools/stream/index.ts";
import {
  ENV_STREAM_API_KEY,
  ENV_STREAM_CDN_HOSTNAME,
  ENV_STREAM_LIBRARY_ID,
  offerSaveEnv,
} from "./create-next-steps.ts";

interface CredentialsArgs {
  library?: string;
  readOnly?: boolean;
  showSecret?: boolean;
  rotate?: boolean;
  force?: boolean;
  saveEnv?: boolean;
}

export const streamLibraryCredentialsCommand =
  stream.nativeFlow<CredentialsArgs>()({
    command: "credentials [library]",
    aliases: ["creds"],
    describe: "Show the Stream API keys for a video library.",
    examples: [
      [
        "$0 stream libraries credentials my-library",
        "Show the library ID and API key (key masked)",
      ],
      [
        "$0 stream libraries credentials my-library --show-secret",
        "Reveal the API key",
      ],
      [
        "$0 stream libraries credentials my-library --read-only",
        "Use the read-only API key instead",
      ],
      [
        "$0 stream libraries credentials my-library --rotate",
        "Reset the API key, then show the new one (masked)",
      ],
      [
        "$0 stream libraries credentials my-library --rotate --read-only --force",
        "Reset the read-only key without asking",
      ],
      [
        "$0 stream libraries credentials my-library --save-env",
        `Save ${ENV_STREAM_LIBRARY_ID} and ${ENV_STREAM_API_KEY} to .env`,
      ],
    ],

    run: ({
      library,
      readOnly,
      showSecret,
      rotate,
      force,
      saveEnv,
      profile,
      output,
      verbose,
      apiKey,
    }) =>
      Effect.gen(function* () {
        const refusal = {
          message: "Rotating an API key needs confirmation.",
          hint: "Pass --force to rotate it without a prompt.",
        };
        if (rotate) yield* requireConfirmable({ force, output }, refusal);

        const config = yield* fromLegacy(() =>
          resolveConfig(profile, apiKey, verbose),
        );

        const lib = yield* resolveLibraryInteractive(library, {
          output,
          force: rotate ? force : undefined,
        });

        const keyKind = readOnly ? "Read-only API key" : "API key";
        const keyLabel = readOnly ? "read-only API key" : "API key";
        const out = yield* Output;

        let rotatedKey: string | undefined;
        if (rotate) {
          const approved = yield* confirmUnlessForced(
            { force, output },
            refusal,
            `Reset the ${keyLabel} for ${lib.Name ?? lib.Id}? Anything still using the old key stops working.`,
          );
          if (!approved) {
            yield* out.log("Cancelled.");
            return null;
          }
          // Rotation goes through the stream tools; they reset, then read the new key back.
          const rotated = yield* spinning("Rotating API key...", () =>
            streamLibrariesRotateKey.invoke(toolContext(config, { verbose }), {
              library: lib.Id as number,
              readOnly: readOnly ?? false,
            }),
          );
          rotatedKey = rotated.apiKey;
          if (output !== "json") yield* out.success(`Rotated the ${keyLabel}.`);
        }

        // A masked empty string reads as "here is your key" and exits 0; say what happened.
        const key = rotatedKey ?? (readOnly ? lib.ReadOnlyApiKey : lib.ApiKey);
        if (!key) {
          return yield* refuse(
            `No ${keyLabel} available for video library ${lib.Name ?? lib.Id}.`,
            "The account key may not be allowed to read it; check the library in the bunny.net dashboard.",
          );
        }

        // The saved key is the one shown: the read-only key under --read-only.
        const withKey = { ...lib, ApiKey: key };
        const ctx = toolContext(config, { verbose });

        if (output === "json") {
          // No prompt here: only --save-env saves.
          const savedToEnv = yield* offerSaveEnv(withKey, saveEnv, output, ctx);
          return {
            libraryId: lib.Id,
            name: lib.Name,
            readOnly: readOnly ?? false,
            rotated: rotate ?? false,
            apiKey: showSecret ? key : maskSecret(key),
            savedToEnv,
          };
        }

        yield* out.log(
          formatKeyValue(
            [
              { key: "Library ID", value: String(lib.Id ?? "") },
              { key: "Name", value: lib.Name ?? "" },
              { key: keyKind, value: showSecret ? key : maskSecret(key) },
            ],
            output,
          ),
        );
        if (showSecret) {
          yield* out.warn("Treat the API key like a password.");
        } else {
          yield* out.dim("Key masked. Pass --show-secret to reveal it.");
        }
        yield* offerSaveEnv(withKey, saveEnv, output, ctx);
        return null;
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibraryCredentialsLeaf = toLeaf(
  streamLibraryCredentialsCommand,
  {
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
    flags: {
      readOnly: {
        ...flag.boolean("read-only", "Show the library's read-only API key"),
        default: false,
      },
      showSecret: {
        ...flag.boolean(
          "show-secret",
          "Reveal the API key (masked by default)",
        ),
        default: false,
      },
      rotate: {
        ...flag.boolean(
          "rotate",
          "Reset the key (or the read-only key with --read-only); anything using the old key stops working",
        ),
        default: false,
      },
      force: {
        ...flag.boolean("force", "Skip the rotation confirmation", {
          alias: "f",
        }),
        default: false,
      },
      saveEnv: flag.boolean(
        "save-env",
        `Save ${ENV_STREAM_LIBRARY_ID}, ${ENV_STREAM_API_KEY} and ${ENV_STREAM_CDN_HOSTNAME} to .env (skips prompt). Use --no-save-env to skip without prompting.`,
      ),
    },
  },
);

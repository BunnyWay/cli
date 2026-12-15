import { Effect } from "effect";
import { StorageRefused, storage } from "@/commands/storage/commands.ts";
import {
  CLIENT_FORMATS,
  type ClientFormat,
  CONNECTION_TYPES,
  type ConnectionType,
  clientType,
  connectionFor,
  connectionJson,
  offerConnectionEnv,
  pickClient,
  pickConnectionType,
  printConnection,
} from "@/commands/storage/connection.ts";
import { isS3Enabled } from "@/commands/storage/s3.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface CredentialsArgs {
  zone?: string;
  connection?: ConnectionType;
  format?: ClientFormat;
  readOnly?: boolean;
  showSecret?: boolean;
  saveEnv?: boolean;
}

/** `bunny storage zones credentials [zone]`: a credential table, a tool config, or JSON; secrets masked unless asked for. */
export const storageZoneCredentialsLeaf = toLeaf(
  storage.nativeFlow<CredentialsArgs>()({
    command: "credentials [zone]",
    aliases: ["creds"],
    describe: "Show connection credentials for a storage zone.",
    examples: [
      [
        "$0 storage zones credentials my-zone",
        "Pick a connection type and show its credentials",
      ],
      [
        "$0 storage zones credentials my-zone --connection ftp --show-secret",
        "Show FTP credentials with the password revealed",
      ],
      [
        "$0 storage zones credentials my-zone --connection http --read-only --show-secret",
        "Reveal the read-only password instead of the read-write one",
      ],
      [
        "$0 storage zones credentials my-zone --connection http --save-env",
        "Save the connection's variables to .env",
      ],
      [
        "$0 storage zones credentials my-zone --format sdk",
        "Print a @bunny.net/storage-sdk snippet",
      ],
      [
        "$0 storage zones credentials my-zone --format rclone >> ~/.config/rclone/rclone.conf",
        "Append an rclone remote",
      ],
      [
        'eval "$(bunny storage zones credentials my-zone --format env)"',
        "Export AWS-compatible env vars",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { connection, format, output } = args;
        const readOnly = args.readOnly === true;
        const showSecret = args.showSecret === true;
        if (format && connection && clientType(format) !== connection) {
          return yield* new StorageRefused({
            message: `--format ${format} is ${clientType(format)} config, but --connection ${connection} was given.`,
            hint: `Drop --format, or pass --connection ${clientType(format)}.`,
          });
        }

        const zone = yield* resolveZone(args.zone, { output, offerLink: true });
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(output);
        const out = yield* Output;

        // Flags are taken as given; only the unguided path opens a picker.
        let type = connection ?? (format ? clientType(format) : undefined);
        let toolFormat = format;
        if (!type && interactive) {
          type = yield* pickConnectionType(zone);
          toolFormat = yield* pickClient(type);
        }
        // Callers from before the picker existed still expect S3.
        type ??= "s3";

        if (type === "s3" && !isS3Enabled(zone)) {
          yield* out.warn(
            `S3 is not enabled on ${zone.Name}, so these credentials will not work.`,
          );
        }

        const conn = yield* connectionFor(zone, type, { readOnly });

        if (output === "json") {
          yield* offerConnectionEnv(conn, {
            saveEnv: args.saveEnv,
            interactive: false,
          });
          // A client config is paste-ready by definition, so it carries the secret even when the fields are masked.
          if (toolFormat && !showSecret) {
            yield* out.warn(
              "Treat the config in this payload like a password.",
            );
          }
          return yield* fromLegacy(() =>
            connectionJson(conn, {
              mask: !showSecret,
              client: toolFormat
                ? { zone, format: toolFormat, readOnly }
                : undefined,
            }),
          );
        }

        yield* printConnection(zone, conn, {
          output,
          mask: !showSecret,
          format: toolFormat,
          readOnly,
        });
        yield* offerConnectionEnv(conn, { saveEnv: args.saveEnv, interactive });
        return undefined;
      }),
    json: (document) => document,
    errors: {},
  }),
  {
    positionals: { zone: positional.string("zone", "Storage zone name or ID") },
    flags: {
      connection: {
        ...flag.string(
          "connection",
          "Connection type: http (HTTP API), ftp, or s3",
        ),
        choices: CONNECTION_TYPES,
      },
      format: {
        ...flag.string(
          "format",
          "Emit client config (sdk, rclone, aws, s3cmd, env) instead of the table",
        ),
        choices: CLIENT_FORMATS,
      },
      readOnly: flag.boolean(
        "read-only",
        "Use the zone's read-only password as the secret",
      ),
      showSecret: flag.boolean(
        "show-secret",
        "Reveal the secret (masked by default)",
      ),
      saveEnv: flag.boolean(
        "save-env",
        "Save the connection's variables to .env (skips the prompt)",
      ),
    },
  },
);

import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { StorageRefused, storage } from "@/commands/storage/commands.ts";
import {
  connectStorageZone,
  uploadFile,
} from "@/commands/storage/files-api.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";

interface UploadArgs {
  file?: string;
  zone?: string;
  to?: string;
  contentType?: string;
  checksum?: boolean;
}

/** Where a file lands: a bare path is used as-is, a trailing slash or a blank means "into this directory" under the file's name. */
export const remotePath = (file: string, destination: string | undefined) =>
  !destination || destination.endsWith("/")
    ? `${destination ?? ""}${basename(file)}`
    : destination;

/** `--to`, else asked; a cancelled prompt fails rather than falling through to the zone root. */
export const uploadDestination = (
  file: string,
  to: string | undefined,
  interactive: boolean,
) =>
  Effect.gen(function* () {
    if (to !== undefined || !interactive) return remotePath(file, to);
    const prompt = yield* Prompt;
    const answer = yield* prompt.text({
      message: "Upload to (blank for the zone root):",
      initial: "",
    });
    return remotePath(file, answer);
  });

// Hash in a streaming pass to avoid buffering the whole file in memory.
async function sha256(source: ReturnType<typeof Bun.file>): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of source.stream()) hasher.update(chunk);
  return hasher.digest("hex").toUpperCase();
}

/** `bunny storage files upload <file>`: one local file, through `@bunny.net/storage-sdk`. */
export const storageFileUploadLeaf = toLeaf(
  storage.native<UploadArgs>()({
    command: "upload <file>",
    describe: "Upload a local file to a storage zone.",
    examples: [
      [
        "$0 storage files upload ./photo.png",
        "Upload to the linked zone's root",
      ],
      [
        "$0 storage files upload ./photo.png --to images/photo.png",
        "Upload under a different name",
      ],
      [
        "$0 storage files upload ./photo.png --to images/",
        "Upload into a directory",
      ],
      [
        "$0 storage files upload ./photo.png --zone my-zone",
        "Upload to a specific zone",
      ],
      [
        "$0 storage files upload ./data.bin --content-type application/json",
        "Override the stored content type",
      ],
      [
        "$0 storage files upload ./backup.tar.gz --checksum",
        "Verify the upload with a SHA256 checksum",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const file = args.file ?? "";
        const source = Bun.file(file);
        if (!(yield* Effect.promise(() => source.exists()))) {
          // Bun.file reports a directory as missing, which reads as the wrong problem.
          const isDirectory = yield* Effect.promise(() =>
            stat(file)
              .then((entry) => entry.isDirectory())
              .catch(() => false),
          );
          return yield* new StorageRefused(
            isDirectory
              ? {
                  message: `${file} is a directory, and upload takes a single file.`,
                  hint: "Upload each file in turn, or use `bunny sites deploy` to publish a built directory.",
                }
              : { message: `File not found: ${file}` },
          );
        }
        const zone = yield* resolveZone(args.zone, {
          output: args.output,
          offerLink: true,
        });
        const interactivity = yield* Interactivity;
        const path = yield* uploadDestination(
          file,
          args.to,
          yield* interactivity.canPrompt(args.output),
        );
        return {
          zone,
          source,
          path,
          contentType: args.contentType,
          checksum: args.checksum === true,
        };
      }),
    program: ({ zone, source, path, contentType, checksum }) =>
      Progress.step(`Uploading ${path}...`)(
        fromLegacy(async () => {
          const sha256Checksum = checksum ? await sha256(source) : undefined;
          await uploadFile(connectStorageZone(zone), path, source, {
            contentType,
            sha256Checksum,
          });
        }),
      ).pipe(Effect.as({ zone: zone.Name, path })),
    render: ({ zone, path }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Uploaded ${path} to ${zone}.`),
      ),
    json: ({ zone, path }) => ({ zone, path, uploaded: true }),
    errors: {},
  }),
  {
    positionals: {
      file: {
        ...positional.string("file", "Path to the local file to upload"),
        required: true,
      },
    },
    flags: {
      zone: flag.string(
        "zone",
        "Storage zone name or ID (defaults to the linked zone)",
        { alias: "z" },
      ),
      to: flag.string(
        "to",
        "Remote path; a trailing slash uploads into that directory under the file's name (prompts if omitted)",
      ),
      contentType: flag.string(
        "content-type",
        "Override the stored content type",
      ),
      checksum: flag.boolean(
        "checksum",
        "Send a SHA256 checksum so the server verifies the upload",
      ),
    },
  },
);

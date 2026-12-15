import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { storage } from "@/commands/storage/commands.ts";
import {
  connectStorageZone,
  downloadFile,
} from "@/commands/storage/files-api.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface DownloadArgs {
  path?: string;
  zone?: string;
  out?: string;
}

/** `bunny storage files download <path>`: streamed to disk, removed again if the download breaks off. */
export const storageFileDownloadLeaf = toLeaf(
  storage.native<DownloadArgs>()({
    command: "download <path>",
    describe: "Download a file from a storage zone.",
    examples: [
      [
        "$0 storage files download images/photo.png",
        "Download from the linked zone to the working directory",
      ],
      [
        "$0 storage files download images/photo.png --out ./local.png",
        "Download to a specific path",
      ],
      [
        "$0 storage files download images/photo.png --zone my-zone",
        "Download from a specific zone",
      ],
    ],
    prepare: (args) =>
      Effect.map(
        resolveZone(args.zone, { output: args.output, offerLink: true }),
        (zone) => {
          const path = args.path ?? "";
          return { zone, path, dest: args.out ?? basename(path) };
        },
      ),
    program: ({ zone, path, dest }) =>
      Progress.step(`Downloading ${path}...`)(
        fromLegacy(async () => {
          // FileSink, unlike Bun.write, won't create the parent dir for --out paths.
          await mkdir(dirname(dest), { recursive: true });
          const { stream } = await downloadFile(connectStorageZone(zone), path);
          const sink = Bun.file(dest).writer();
          try {
            for await (const chunk of stream) sink.write(chunk);
            await sink.end();
          } catch (err) {
            // Don't leave a truncated file behind on a failed download.
            await Promise.resolve(sink.end()).catch(() => {});
            await Bun.file(dest)
              .unlink()
              .catch(() => {});
            throw err;
          }
        }),
      ).pipe(Effect.as({ zone: zone.Name, path, out: dest })),
    render: ({ path, out }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Downloaded ${path} to ${out}.`),
      ),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      path: {
        ...positional.string("path", "Path to the file within the zone"),
        required: true,
      },
    },
    flags: {
      zone: flag.string(
        "zone",
        "Storage zone name or ID (defaults to the linked zone)",
        { alias: "z" },
      ),
      out: flag.string(
        "out",
        "Local destination path (defaults to the file name)",
      ),
    },
  },
);

import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { storage } from "@/commands/storage/commands.ts";
import { connectStorageZone, listFiles } from "@/commands/storage/files-api.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

interface ListArgs {
  path?: string;
  zone?: string;
}

/** `bunny storage files list [path]`: directories first, then files, by name. */
export const storageFileListLeaf = toLeaf(
  storage.native<ListArgs>()({
    command: "list [path]",
    aliases: ["ls"],
    describe: "List files in a storage zone directory.",
    examples: [
      ["$0 storage files list", "List the linked zone's root"],
      ["$0 storage files list images/", "List files in a directory"],
      ["$0 storage files list --zone my-zone", "List another zone's root"],
    ],
    prepare: (args) =>
      Effect.map(
        resolveZone(args.zone, { output: args.output, offerLink: true }),
        (zone) => ({ zone, path: args.path ?? "" }),
      ),
    program: ({ zone, path }) =>
      Progress.step("Listing files...")(
        fromLegacy(() => listFiles(connectStorageZone(zone), path)),
      ).pipe(
        Effect.map((files) => ({
          path,
          files: [...files].sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
            return a.objectName.localeCompare(b.objectName);
          }),
        })),
      ),
    render: ({ path, files }, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (files.length === 0) {
          const where = path ? `"${path}"` : "the zone root";
          return yield* output.info(
            `No files found at ${where}. The path may be empty or not exist.`,
          );
        }
        yield* output.log(
          formatTable(
            ["Name", "Type", "Size"],
            files.map((file) => [
              file.isDirectory ? `${file.objectName}/` : file.objectName,
              file.isDirectory ? "dir" : "file",
              file.isDirectory ? "-" : formatBytes(file.length),
            ]),
            args.output,
          ),
        );
      }),
    json: ({ files }) => files,
    errors: {},
  }),
  {
    positionals: {
      path: positional.string(
        "path",
        "Directory path within the zone (defaults to the root)",
      ),
    },
    flags: {
      zone: flag.string(
        "zone",
        "Storage zone name or ID (defaults to the linked zone)",
        { alias: "z" },
      ),
    },
  },
);

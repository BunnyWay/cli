import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { storage } from "@/commands/storage/commands.ts";
import {
  connectStorageZone,
  deleteFile,
  isZoneRoot,
} from "@/commands/storage/files-api.ts";
import { resolveZone } from "@/commands/storage/zones.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";

interface RemoveArgs {
  path?: string;
  zone?: string;
  force?: boolean;
}

/** `bunny storage files remove <path>`: a trailing slash deletes a directory; the root also needs the zone's name typed. */
export const storageFileRemoveLeaf = toLeaf(
  storage.native<RemoveArgs>()({
    command: "remove <path>",
    aliases: ["rm"],
    describe: "Delete a file or directory from a storage zone.",
    examples: [
      ["$0 storage files remove images/photo.png", "Delete a file"],
      [
        "$0 storage files remove images/ --force",
        "Delete a directory without confirmation",
      ],
      [
        "$0 storage files remove images/photo.png --zone my-zone",
        "Delete from a specific zone",
      ],
      ["$0 storage files remove /", "Delete every file in the zone"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const path = args.path ?? "";
        // Destructive: --force must not silently delete from a picked zone, and no link offer.
        const zone = yield* resolveZone(args.zone, {
          output: args.output,
          force: args.force,
        });
        const isRoot = isZoneRoot(path);
        yield* requireConfirmable(args, {
          message: isRoot
            ? `Emptying ${zone.Name} needs a confirmation prompt.`
            : `Deleting "${path}" needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        });
        if (!args.force) {
          const prompt = yield* Prompt;
          const confirmed = yield* prompt.gate({
            message: isRoot
              ? `Delete every file in ${zone.Name}? This cannot be undone.`
              : path.endsWith("/")
                ? `Delete directory ${path} and all of its contents from ${zone.Name}?`
                : `Delete ${path} from ${zone.Name}?`,
          });
          if (!confirmed) return Declined;
          // Emptying the zone root is as destructive as deleting the zone, so match its typed confirmation.
          if (isRoot && !(yield* prompt.typedGate(zone.Name ?? "")))
            return Declined;
        }
        return { zone, path, isRoot };
      }),
    program: ({ zone, path, isRoot }) =>
      Progress.step("Deleting...")(
        fromLegacy(() => deleteFile(connectStorageZone(zone), path)),
      ).pipe(Effect.as({ zone: zone.Name, path, isRoot })),
    render: ({ zone, path, isRoot }) =>
      Effect.flatMap(Output, (output) =>
        output.success(
          isRoot
            ? `Deleted all files from ${zone}.`
            : `Deleted ${path} from ${zone}.`,
        ),
      ),
    json: ({ zone, path }) => ({ zone, path, removed: true }),
    errors: {},
  }),
  {
    positionals: {
      path: {
        ...positional.string(
          "path",
          "Path to the file or directory within the zone",
        ),
        required: true,
      },
    },
    flags: {
      zone: flag.string(
        "zone",
        "Storage zone name or ID (defaults to the linked zone)",
        { alias: "z" },
      ),
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);

import { Effect } from "effect";
import { deleteCollection } from "@/commands/stream/collection-api.ts";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import {
  confirmUnlessForced,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";
import { resolveCollectionInteractive } from "./interactive.ts";

interface CollectionDeleteArgs {
  collection?: string;
  lib?: string;
  force?: boolean;
}

/** The confirmation question: the API cascade-deletes a collection's videos, so it names the count going with it. */
export function collectionDeleteQuestion(
  name: string | null | undefined,
  videoCount: number | undefined,
): string {
  return `Delete collection ${name} and the ${videoCount ?? 0} video(s) inside it? This cannot be undone.`;
}

export const streamCollectionDeleteCommand =
  stream.nativeFlow<CollectionDeleteArgs>()({
    command: "delete [collection]",
    aliases: ["rm", "remove"],
    describe: "Delete a collection and the videos inside it.",
    examples: [
      [
        "$0 stream collections delete 8a7b6c5d-...",
        "Delete a collection and its videos",
      ],
      [
        "$0 stream collections delete 8a7b6c5d-... --force",
        "Skip confirmation",
      ],
      ["$0 stream collections delete", "Pick a collection interactively"],
    ],
    run: ({ collection: ref, lib, force, profile, output, verbose, apiKey }) =>
      Effect.gen(function* () {
        // Destructive, so --force disables both pickers instead of picking for you.
        const { client, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          force,
        });
        const collection = yield* resolveCollectionInteractive(
          client,
          libraryId,
          ref,
          { output, force },
        );
        const videoCount = collection.videoCount ?? 0;

        const confirmed = yield* confirmUnlessForced(
          { force, output },
          {
            message: `Deleting "${collection.name}" and the ${videoCount} video(s) inside it needs a confirmation prompt.`,
            hint: "Re-run with --force to delete non-interactively.",
          },
          collectionDeleteQuestion(collection.name, collection.videoCount),
        );
        const out = yield* Output;
        if (!confirmed) {
          yield* out.log("Cancelled.");
          return null;
        }

        yield* spinning("Deleting collection...", () =>
          deleteCollection(client, libraryId, collection.guid as string),
        );

        if (output !== "json") {
          yield* out.success(`Deleted collection ${collection.name}.`);
          if (videoCount > 0)
            yield* out.dim(
              `The ${videoCount} video(s) inside it were deleted too.`,
            );
        }
        return {
          id: collection.guid,
          name: collection.name,
          removed: true,
          videosDeleted: videoCount,
        };
      }),
    json: (result) => result,
    errors: {},
  });

export const streamCollectionDeleteLeaf = toLeaf(
  streamCollectionDeleteCommand,
  {
    positionals: {
      collection: positional.string("collection", "Collection ID"),
    },
    flags: {
      lib: libFlag,
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);

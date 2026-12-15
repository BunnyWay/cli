import { Effect } from "effect";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import { stream } from "@/commands/stream/effect.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";
import { resolveCollectionInteractive } from "./interactive.ts";

interface CollectionShowArgs {
  collection?: string;
  lib?: string;
}

export const streamCollectionShowCommand =
  stream.nativeFlow<CollectionShowArgs>()({
    command: "show [collection]",
    describe: "Show details for a collection.",
    examples: [
      ["$0 stream collections show 8a7b6c5d-...", "Show a collection by ID"],
      ["$0 stream collections show", "Pick a collection interactively"],
      [
        "$0 stream collections show 8a7b6c5d-... --output json",
        "JSON output (includes preview image URLs)",
      ],
      [
        "$0 stream collections show 8a7b6c5d-... --lib 12345",
        "A collection in a specific library",
      ],
    ],
    run: ({ collection: ref, lib, profile, output, verbose, apiKey }) =>
      Effect.gen(function* () {
        const { client, library, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          offerLink: true,
        });
        const collection = yield* resolveCollectionInteractive(
          client,
          libraryId,
          ref,
          { output },
        );
        if (output === "json") return collection;

        const out = yield* Output;
        yield* out.log(
          formatKeyValue(
            [
              { key: "ID", value: collection.guid ?? "" },
              { key: "Name", value: collection.name ?? "" },
              { key: "Videos", value: String(collection.videoCount ?? 0) },
              { key: "Size", value: formatBytes(collection.totalSize ?? 0) },
              {
                key: "Library",
                value: `${library.Name ?? ""} (${collection.videoLibraryId ?? libraryId})`,
              },
            ],
            output,
          ),
        );
        yield* out.dim(
          `List its videos with \`bunny stream videos list --collection ${collection.guid}\`.`,
        );
        return collection;
      }),
    json: (collection) => collection,
    errors: {},
  });

export const streamCollectionShowLeaf = toLeaf(streamCollectionShowCommand, {
  positionals: { collection: positional.string("collection", "Collection ID") },
  flags: { lib: libFlag },
});

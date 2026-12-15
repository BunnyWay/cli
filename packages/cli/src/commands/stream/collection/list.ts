import { Effect } from "effect";
import {
  type CollectionModel,
  fetchCollections,
} from "@/commands/stream/collection-api.ts";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import { spinning, stream } from "@/commands/stream/effect.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";

interface CollectionListArgs {
  lib?: string;
  search?: string;
}

export const streamCollectionListCommand =
  stream.nativeFlow<CollectionListArgs>()({
    command: "list",
    aliases: ["ls"],
    describe: "List the collections in a Stream video library.",
    examples: [
      ["$0 stream collections list", "List collections in the linked library"],
      ["$0 stream collections list --lib 12345", "List a specific library's"],
      ["$0 stream collections list --search tutorial", "Filter by name"],
    ],
    run: ({ lib, search, profile, output, verbose, apiKey }) =>
      Effect.gen(function* () {
        const { client, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          offerLink: true,
        });
        const collections: CollectionModel[] = yield* spinning(
          "Fetching collections...",
          () => fetchCollections(client, libraryId, { search }),
        );
        if (output === "json") return collections;

        const out = yield* Output;
        if (collections.length === 0) {
          yield* out.info("No collections found.");
          yield* out.dim(
            "Create one with `bunny stream collections create <name>`.",
          );
          return collections;
        }
        yield* out.log(
          formatTable(
            ["ID", "Name", "Videos", "Size"],
            collections.map((collection) => [
              collection.guid ?? "",
              collection.name ?? "",
              String(collection.videoCount ?? 0),
              formatBytes(collection.totalSize ?? 0),
            ]),
            output,
          ),
        );
        return collections;
      }),
    json: (collections) => collections,
    errors: {},
  });

export const streamCollectionListLeaf = toLeaf(streamCollectionListCommand, {
  flags: {
    lib: libFlag,
    search: flag.string(
      "search",
      "Only list collections matching this search term",
    ),
  },
});

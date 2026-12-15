import { Effect } from "effect";
import { fromLegacy, stream } from "@/commands/stream/effect.ts";
import { nameArg } from "@/commands/stream/name-arg.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";
import { runCollectionUpdate } from "./update.ts";

interface CollectionRenameArgs {
  collection?: string;
  newName?: string;
  lib?: string;
  name?: string;
}

// Hidden: the old spelling of `collections update`, kept with its original arguments.
export const streamCollectionRenameCommand =
  stream.nativeFlow<CollectionRenameArgs>()({
    command: "rename [collection] [new-name]",
    describe: "Rename a collection.",
    run: ({ newName, name, ...args }) =>
      Effect.flatMap(
        fromLegacy(() => nameArg(newName, name)),
        (resolved) => runCollectionUpdate({ ...args, name: resolved }),
      ),
    json: (collection) => collection,
    errors: {},
  });

export const streamCollectionRenameLeaf = toLeaf(
  streamCollectionRenameCommand,
  {
    hidden: true,
    positionals: {
      collection: positional.string("collection", "Collection ID"),
      newName: positional.string(
        "new-name",
        "New collection name (or use --name)",
      ),
    },
    flags: {
      lib: libFlag,
      name: flag.string("name", "New collection name"),
    },
  },
);

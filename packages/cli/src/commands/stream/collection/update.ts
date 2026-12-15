import { Effect } from "effect";
import {
  type CollectionModel,
  fetchCollection,
  renameCollection,
} from "@/commands/stream/collection-api.ts";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import {
  canPrompt,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";
import { resolveCollectionInteractive } from "./interactive.ts";

export interface CollectionUpdateArgs {
  collection?: string;
  lib?: string;
  name?: string;
}

/**
 * The new collection name, or undefined when the prompt was cancelled or blank.
 * The name is the only mutable field, so an unattended run without `--name` has nothing to do.
 */
export const nextCollectionName = (
  current: string,
  name: string | undefined,
  interactive: boolean,
) =>
  Effect.gen(function* () {
    const explicit = name?.trim();
    if (explicit) return explicit;
    if (!interactive) {
      return yield* refuse(
        "Nothing to update.",
        "Pass the new name: bunny stream collections update <collection> --name <name>",
      );
    }
    const prompt = yield* Prompt;
    const value = yield* prompt
      .text({ message: "Collection name:", initial: current })
      .pipe(Effect.catchTag("PromptUnanswered", () => Effect.succeed("")));
    return value.trim() || undefined;
  });

/** The update itself, shared with the hidden `collections rename`. */
export const runCollectionUpdate = (
  args: CollectionUpdateArgs &
    Pick<GlobalArgs, "profile" | "output" | "verbose" | "apiKey">,
) =>
  Effect.gen(function* () {
    const {
      collection: ref,
      lib,
      name,
      profile,
      output,
      verbose,
      apiKey,
    } = args;
    const { client, libraryId } = yield* streamLibraryContext({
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

    const out = yield* Output;
    const wanted = yield* nextCollectionName(
      collection.name ?? "",
      name,
      yield* canPrompt(output),
    );
    if (wanted === undefined) {
      yield* out.log("Cancelled.");
      return null;
    }
    if (wanted === collection.name) {
      if (output !== "json") yield* out.log("Name unchanged.");
      return collection;
    }

    const guid = collection.guid as string;
    yield* spinning("Renaming collection...", () =>
      renameCollection(client, libraryId, guid, wanted),
    );
    // The update endpoint answers with a status, so read the collection back.
    const updated: CollectionModel = yield* spinning(
      "Reading collection...",
      () => fetchCollection(client, libraryId, guid),
    );
    if (output !== "json")
      yield* out.success(`Renamed ${collection.name} to ${updated.name}.`);
    return updated;
  });

export const streamCollectionUpdateCommand =
  stream.nativeFlow<CollectionUpdateArgs>()({
    command: "update [collection]",
    describe: "Update a collection's name.",
    examples: [
      [
        "$0 stream collections update 8a7b6c5d-... --name Tutorials",
        "Rename a collection",
      ],
      ["$0 stream collections update", "Pick a collection, then edit its name"],
    ],
    run: (args) => runCollectionUpdate(args),
    json: (collection) => collection,
    errors: {},
  });

export const streamCollectionUpdateLeaf = toLeaf(
  streamCollectionUpdateCommand,
  {
    positionals: {
      collection: positional.string("collection", "Collection ID"),
    },
    flags: {
      lib: libFlag,
      name: flag.string("name", "New collection name (prompts if omitted)"),
    },
  },
);

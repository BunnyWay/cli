import { Effect } from "effect";
import {
  type CollectionModel,
  fetchCollection,
  fetchCollections,
} from "@/commands/stream/collection-api.ts";
import {
  canPrompt,
  orRefuse,
  refuse,
  spinning,
} from "@/commands/stream/effect.ts";
import type { StreamClient } from "@/commands/stream/videos-api.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";

/**
 * Resolve a collection by ID, or let the person pick one from the library when
 * no reference is given. Never prompts unattended, under JSON or with `force`.
 */
export const resolveCollectionInteractive = (
  client: StreamClient,
  libraryId: number,
  ref: string | undefined,
  opts: { output?: OutputFormat; force?: boolean } = {},
) =>
  Effect.gen(function* () {
    if (ref) {
      return yield* spinning("Resolving collection...", () =>
        fetchCollection(client, libraryId, ref),
      );
    }

    if (opts.force || !(yield* canPrompt(opts.output))) {
      return yield* refuse(
        "A collection is required.",
        "Pass the collection ID, which `bunny stream collections list` prints.",
      );
    }

    const collections = yield* spinning("Fetching collections...", () =>
      fetchCollections(client, libraryId),
    );
    if (collections.length === 0) {
      return yield* refuse(
        "No collections found in this library.",
        'Create one with "bunny stream collections create <name>".',
      );
    }

    const prompt = yield* Prompt;
    const picked: CollectionModel = yield* prompt
      .select({
        message: "Collection:",
        choices: collections.map((collection) => ({
          title: `${collection.name} (${collection.videoCount ?? 0} video(s))`,
          value: collection,
        })),
      })
      .pipe(orRefuse("A collection is required."));
    // The listing returns full collection models, so the picked one needs no re-fetch.
    return picked;
  });

import { Effect } from "effect";
import { createCollection } from "@/commands/stream/collection-api.ts";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import {
  canPrompt,
  orRefuse,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./flags.ts";

interface CollectionCreateArgs {
  name?: string;
  lib?: string;
}

const NAME_REQUIRED = [
  "A collection name is required.",
  "Pass the name: bunny stream collections create Tutorials",
] as const;

export const streamCollectionCreateCommand =
  stream.nativeFlow<CollectionCreateArgs>()({
    command: "create [name]",
    aliases: ["add"],
    describe: "Create a collection in a Stream video library.",
    examples: [
      ["$0 stream collections create Tutorials", "Create a collection"],
      ["$0 stream collections create", "Interactive: prompts for the name"],
      [
        "$0 stream collections create Tutorials --lib 12345",
        "Create it in a specific library",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { lib, profile, output, verbose, apiKey } = args;
        let wanted = args.name?.trim() || undefined;
        const interactive = yield* canPrompt(output);

        // Fail on a missing name before any API call, since an unattended run has no way to supply one later.
        if (!wanted && !interactive) return yield* refuse(...NAME_REQUIRED);

        const { client, library, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          offerLink: true,
        });

        if (!wanted) {
          const prompt = yield* Prompt;
          const value = yield* prompt
            .text({ message: "Name for the new collection:" })
            .pipe(orRefuse(...NAME_REQUIRED));
          wanted = value.trim() || undefined;
        }
        if (!wanted) return yield* refuse(...NAME_REQUIRED);
        const name = wanted;

        const collection = yield* spinning(
          `Creating collection ${name}...`,
          () => createCollection(client, libraryId, name),
        );

        if (output !== "json") {
          const out = yield* Output;
          yield* out.success(
            `Created collection ${collection.name} in ${library.Name}.`,
          );
          yield* out.log(`ID: ${collection.guid}`);
          yield* out.dim(
            "Put videos in it with `bunny stream videos upload --collection <id>` or `videos update --collection <id>`.",
          );
        }
        return collection;
      }),
    json: (collection) => collection,
    errors: {},
  });

export const streamCollectionCreateLeaf = toLeaf(
  streamCollectionCreateCommand,
  {
    positionals: {
      name: positional.string("name", "Name for the new collection"),
    },
    flags: { lib: libFlag },
  },
);

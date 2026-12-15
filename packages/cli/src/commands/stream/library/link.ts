import { Effect } from "effect";
import { fromLegacy, stream } from "@/commands/stream/effect.ts";
import {
  resolveLibraryInteractive,
  writeStreamManifest,
} from "@/commands/stream/interactive.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface LinkArgs {
  library?: string;
}

export const streamLibraryLinkCommand = stream.nativeFlow<LinkArgs>()({
  command: "link [library]",
  describe: "Link the current directory to a Stream video library.",
  examples: [
    ["$0 stream libraries link", "Interactive selection"],
    ["$0 stream libraries link my-library", "Direct link by name or ID"],
  ],
  run: ({ library: ref, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      // Always re-pick: linking is how the manifest changes, so the existing one must not short-circuit.
      const lib = yield* resolveLibraryInteractive(ref, {
        output,
        ignoreManifest: true,
      });
      writeStreamManifest(lib);

      if (output !== "json") {
        const out = yield* Output;
        yield* out.success(`Linked to ${lib.Name} (${lib.Id}).`);
      }
      return { id: lib.Id, name: lib.Name };
    }),
  json: (result) => result,
  jsonStyle: "compact",
  errors: {},
});

export const streamLibraryLinkLeaf = toLeaf(streamLibraryLinkCommand, {
  positionals: {
    library: positional.string("library", "Video library name or ID"),
  },
});

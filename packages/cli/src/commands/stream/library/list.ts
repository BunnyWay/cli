import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import {
  fetchLibraries,
  toSafeVideoLibrary,
  type VideoLibraryModel,
} from "@/commands/stream/api.ts";
import { fromLegacy, spinning, stream } from "@/commands/stream/effect.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

export const streamLibraryListCommand = stream.nativeFlow()({
  command: "list",
  aliases: ["ls"],
  describe: "List all Stream video libraries.",
  examples: [
    ["$0 stream libraries list", "List all video libraries"],
    ["$0 stream libraries list --output json", "JSON output"],
  ],
  run: ({ profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const libraries: VideoLibraryModel[] = yield* Progress.step(
        "Fetching video libraries...",
      )(fetchLibraries);
      if (output === "json") return libraries;

      const out = yield* Output;
      if (libraries.length === 0) {
        yield* out.info("No video libraries found.");
        return libraries;
      }
      yield* out.log(
        formatTable(
          ["ID", "Name", "Videos", "Storage", "Traffic", "Regions"],
          libraries.map((lib) => [
            String(lib.Id ?? ""),
            lib.Name ?? "",
            String(lib.VideoCount ?? 0),
            formatBytes(lib.StorageUsage ?? 0),
            formatBytes(lib.TrafficUsage ?? 0),
            (lib.ReplicationRegions ?? []).join(", "),
          ]),
          output,
        ),
      );
      return libraries;
    }),
  json: (libraries) => libraries.map(toSafeVideoLibrary),
  errors: {},
});

export const streamLibraryListLeaf = toLeaf(streamLibraryListCommand);

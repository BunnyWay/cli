import { Effect } from "effect";
import { toSafeVideoLibrary } from "@/commands/stream/api.ts";
import { fromLegacy, stream } from "@/commands/stream/effect.ts";
import { resolveLibraryInteractive } from "@/commands/stream/interactive.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatDateTime, formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

interface LibraryShowArgs {
  library?: string;
}

export const streamLibraryShowCommand = stream.nativeFlow<LibraryShowArgs>()({
  command: "show [library]",
  describe: "Show details for a Stream video library.",
  examples: [
    ["$0 stream libraries show my-library", "Show library details"],
    ["$0 stream libraries show 12345", "Show a library by ID"],
    ["$0 stream libraries show my-library --output json", "JSON output"],
  ],

  run: ({ library, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const lib = yield* resolveLibraryInteractive(library, {
        output,
        offerLink: true,
      });
      if (output === "json") return lib;
      const out = yield* Output;

      // No output format prints the raw keys; `bunny stream libraries credentials`
      // is the deliberate way to retrieve them.
      yield* out.log(
        formatKeyValue(
          [
            { key: "ID", value: String(lib.Id ?? "") },
            { key: "Name", value: lib.Name ?? "" },
            { key: "Videos", value: String(lib.VideoCount ?? 0) },
            { key: "Storage", value: formatBytes(lib.StorageUsage ?? 0) },
            { key: "Traffic", value: formatBytes(lib.TrafficUsage ?? 0) },
            {
              key: "Replication regions",
              value: (lib.ReplicationRegions ?? []).join(", ") || "—",
            },
            { key: "Pull zone ID", value: String(lib.PullZoneId ?? "—") },
            { key: "Storage zone ID", value: String(lib.StorageZoneId ?? "—") },
            {
              key: "Enabled resolutions",
              value: lib.EnabledResolutions ?? "—",
            },
            {
              key: "Token auth",
              value: lib.PlayerTokenAuthenticationEnabled
                ? "Enabled"
                : "Disabled",
            },
            { key: "DRM", value: lib.EnableDRM ? "Enabled" : "Disabled" },
            {
              key: "Transcribing",
              value: lib.EnableTranscribing ? "Enabled" : "Disabled",
            },
            { key: "Created", value: formatDateTime(lib.DateCreated) },
            { key: "Modified", value: formatDateTime(lib.DateModified) },
          ],
          output,
        ),
      );
      yield* out.dim(
        `Run "bunny stream libraries credentials ${lib.Name}" for the API key.`,
      );
      return lib;
    }),
  json: (lib) => toSafeVideoLibrary(lib),
  errors: {},
});

export const streamLibraryShowLeaf = toLeaf(streamLibraryShowCommand, {
  positionals: {
    library: positional.string("library", "Video library name or ID"),
  },
});

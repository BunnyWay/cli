import type { Overlay } from "./types.ts";

/** The single-call video library reads in the Core spec; everything else in `bunny stream` is hand-written on the Stream client. */
export default {
  api: "core",
  commands: {
    GetVideoLibraryLanguagesEndpoint_GetVideoLibraryLanguages:
      "stream libraries languages",
    GetTranscribingStatisticsEndpoint_Statistics:
      "stream libraries transcription-stats",
    GetDrmStatisticsEndpoint_Statistics: "stream libraries drm-stats",
  },
  calls: {
    GetVideoLibraryEndpoint_GetVideoLibrary: "stream.libraries.get",
    AddVideoLibraryEndpoint_AddVideoLibrary: "stream.libraries.add",
    UpdateVideoLibraryEndpoint_UpdateVideoLibrary: "stream.libraries.update",
    DeleteVideoLibraryEndpoint_DeleteVideoLibrary: "stream.libraries.delete",
  },
  views: {
    VideoLibraryLanguage: [
      "ShortCode",
      "Name",
      "SupportTranscribing",
      "SupportPlayerTranslation",
      "TranscribingAccuracy",
    ],
    VideoLibraryTranscriptionStatisticsModel: ["TotalTranscriptionSeconds"],
    VideoLibraryDrmStatisticsModel: ["TotalLicensesIssued"],
  },
  dx: {
    "stream libraries languages": {
      describe: "List the languages Stream can transcribe and translate.",
      examples: [
        ["$0 stream libraries languages", "Every supported language"],
        ["$0 stream libraries languages --output json", "JSON output"],
      ],
    },
    "stream libraries transcription-stats": {
      describe: "Show a video library's transcription usage.",
      pick: { id: { from: "stream.libraries", label: "Video library" } },
      examples: [
        [
          "$0 stream libraries transcription-stats 12345 --date-from 2026-12-01",
          "Seconds transcribed since the 1st",
        ],
      ],
    },
    "stream libraries drm-stats": {
      describe: "Show how many DRM licenses a video library has issued.",
      pick: { id: { from: "stream.libraries", label: "Video library" } },
      examples: [
        [
          "$0 stream libraries drm-stats 12345",
          "Licenses over the last 14 days",
        ],
      ],
    },
  },
  pickSources: {
    "stream.libraries": "ListVideoLibrariesEndpoint_ListVideoLibraries",
  },
} satisfies Overlay;

import { Effect } from "effect";
import { logger } from "@/core/logger.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { type Group, group, isGroup, type Loader } from "@/root/tree.ts";

/** Leaves of the family, by file. */
const library = {
  list: () => import("./library/list.ts").then((m) => m.streamLibraryListLeaf),
  create: () =>
    import("./library/create.ts").then((m) => m.streamLibraryCreateLeaf),
  show: () => import("./library/show.ts").then((m) => m.streamLibraryShowLeaf),
  update: () =>
    import("./library/update.ts").then((m) => m.streamLibraryUpdateLeaf),
  credentials: () =>
    import("./library/credentials.ts").then(
      (m) => m.streamLibraryCredentialsLeaf,
    ),
  link: () => import("./library/link.ts").then((m) => m.streamLibraryLinkLeaf),
  unlink: () =>
    import("./library/unlink.ts").then((m) => m.streamLibraryUnlinkLeaf),
  delete: () =>
    import("./library/delete.ts").then((m) => m.streamLibraryDeleteLeaf),
};

const video = {
  transcribe: () =>
    import("./video/transcribe.ts").then((m) => m.streamVideoTranscribeLeaf),
  smart: () => import("./video/smart.ts").then((m) => m.streamVideoSmartLeaf),
};

const captions = {
  add: () =>
    import("./video/captions/add.ts").then((m) => m.streamCaptionAddLeaf),
  remove: () =>
    import("./video/captions/remove.ts").then((m) => m.streamCaptionRemoveLeaf),
};

/** Runnable under an old spelling, left out of help. */
const hidden =
  (load: Loader): Loader =>
  () =>
    load().then((leaf) => ({ ...leaf, hidden: true as const }));

const PREVIEW =
  "The `bunny stream` commands are in Public Preview and may change. Report feedback and bugs at https://github.com/BunnyWay/cli/issues";

/** Every leaf first says the family is in preview, except under JSON. */
const previewed = (node: Group): Group => ({
  ...node,
  commands: Object.fromEntries(
    Object.entries(node.commands).map(([key, entry]) => [
      key,
      isGroup(entry) ? previewed(entry) : withNotice(entry),
    ]),
  ),
  ...(node.default ? { default: withNotice(node.default) } : {}),
});

const withNotice =
  (load: Loader): Loader =>
  () =>
    load().then(
      (leaf): NativeLeaf => ({
        ...leaf,
        run: (path, args, globals) =>
          Effect.zipRight(
            Effect.sync(() => {
              if (globals.output !== "json") logger.info(PREVIEW);
            }),
            leaf.run(path, args, globals),
          ),
      }),
    );

/** `bunny stream`: video libraries, their videos, collections, captions and imports. */
export const family: Group = previewed(
  group("Manage Stream video libraries and videos (preview).", {
    libraries: group(
      "Manage Stream video libraries.",
      {
        ...library,
        player: group("Manage a video library's Bunny Player settings.", {
          show: () =>
            import("./library/player/show.ts").then(
              (m) => m.streamLibraryPlayerShowLeaf,
            ),
          update: () =>
            import("./library/player/update.ts").then(
              (m) => m.streamLibraryPlayerUpdateLeaf,
            ),
          reset: () =>
            import("./library/player/reset.ts").then(
              (m) => m.streamLibraryPlayerResetLeaf,
            ),
        }),
        security: group(
          "Manage a video library's security settings: tokens, domains, direct play, Basic DRM.",
          {
            show: () =>
              import("./library/security/show.ts").then(
                (m) => m.streamLibrarySecurityShowLeaf,
              ),
            update: () =>
              import("./library/security/update.ts").then(
                (m) => m.streamLibrarySecurityUpdateLeaf,
              ),
            "reset-token": () =>
              import("./library/security/reset-token.ts").then(
                (m) => m.streamLibrarySecurityResetTokenLeaf,
              ),
          },
        ),
      },
      { aliases: ["library", "lib"] },
    ),
    videos: group(
      "Manage the videos in a Stream video library.",
      {
        list: () =>
          import("./video/list.ts").then((m) => m.streamVideoListLeaf),
        show: () =>
          import("./video/show.ts").then((m) => m.streamVideoShowLeaf),
        upload: () =>
          import("./video/upload.ts").then((m) => m.streamVideoUploadLeaf),
        fetch: () =>
          import("./video/fetch.ts").then((m) => m.streamVideoFetchLeaf),
        update: () =>
          import("./video/update.ts").then((m) => m.streamVideoUpdateLeaf),
        thumbnail: () =>
          import("./video/thumbnail.ts").then(
            (m) => m.streamVideoThumbnailLeaf,
          ),
        resolutions: () =>
          import("./video/resolutions.ts").then(
            (m) => m.streamVideoResolutionsLeaf,
          ),
        cleanup: () =>
          import("./video/cleanup.ts").then((m) => m.streamVideoCleanupLeaf),
        stats: () =>
          import("./video/stats.ts").then((m) => m.streamVideoStatsLeaf),
        embed: () =>
          import("./video/embed.ts").then((m) => m.streamVideoEmbedLeaf),
        ...video,
        encode: () =>
          import("./video/encode.ts").then((m) => m.streamVideoEncodeLeaf),
        captions: group(
          "Upload and remove caption files for a video.",
          captions,
          { aliases: ["caption"] },
        ),
        delete: () =>
          import("./video/delete.ts").then((m) => m.streamVideoDeleteLeaf),
      },
      { aliases: ["video"] },
    ),
    collections: group(
      "Group a library's videos into collections.",
      {
        list: () =>
          import("./collection/list.ts").then(
            (m) => m.streamCollectionListLeaf,
          ),
        create: () =>
          import("./collection/create.ts").then(
            (m) => m.streamCollectionCreateLeaf,
          ),
        show: () =>
          import("./collection/show.ts").then(
            (m) => m.streamCollectionShowLeaf,
          ),
        update: () =>
          import("./collection/update.ts").then(
            (m) => m.streamCollectionUpdateLeaf,
          ),
        rename: () =>
          import("./collection/rename.ts").then(
            (m) => m.streamCollectionRenameLeaf,
          ),
        delete: () =>
          import("./collection/delete.ts").then(
            (m) => m.streamCollectionDeleteLeaf,
          ),
      },
      { aliases: ["collection"] },
    ),
    // One leaf that runs the import, or `list` / `status` when named: a flag value after `import` is no subcommand.
    import: () => import("./import/index.ts").then((m) => m.streamImportLeaf),
    link: library.link,
    unlink: library.unlink,
    regions: () => import("./regions.ts").then((m) => m.streamRegionsLeaf),
    transcribe: hidden(video.transcribe),
    smart: hidden(video.smart),
    // Old spellings: `encode enable` is `libraries update --encoding-tier premium`, `encode reencode` is `videos encode`.
    encode: group(
      "Re-encode videos.",
      {
        enable: () =>
          import("./encode/enable.ts").then((m) => m.streamEncodeEnableLeaf),
        reencode: () =>
          import("./video/encode.ts").then((m) => m.streamEncodeReencodeLeaf),
      },
      { hidden: true },
    ),
    captions: group("Upload and remove caption files for a video.", captions, {
      hidden: true,
      aliases: ["caption"],
    }),
  }),
);

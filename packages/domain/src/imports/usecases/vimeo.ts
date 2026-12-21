/** Vimeo: a token's videos, and its projects as folders. */
import type { CommandInputError } from "@bunny.net/catalogue";
import { Effect, type Schema } from "effect";
import { VimeoFolderWire, VimeoPage, VimeoVideoWire, vimeoDownload, vimeoFolder, vimeoVideo } from "../mapping.ts";
import type { SourceSpec } from "../model.ts";
import { type Adapter, asIs, authHeaders, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

const VIMEO = "https://api.vimeo.com";
const VIMEO_FIELDS = "uri,name,duration,width,height,download";

export const vimeo = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.map(authHeaders(spec.auth, input), (auth) => {
    const headers = { ...auth, Accept: "application/vnd.vimeo.*+json;version=3.4" };
    const hint = "Create a token at https://developer.vimeo.com/apps with the public, private and video_files scopes.";
    const pages = <S extends Schema.Top>(path: string, item: S) =>
      Effect.gen(function* () {
        const items: Array<S["Type"]> = [];
        let next: string | null | undefined = path;
        while (next) {
          const answer = yield* call("Vimeo", { url: `${VIMEO}${next}`, headers }, hint);
          const page: {
            readonly data: ReadonlyArray<S["Type"]>;
            readonly paging?: { readonly next?: string | null } | null;
          } = yield* json("Vimeo", answer, VimeoPage(item));
          items.push(...page.data);
          next = page.paging?.next;
        }
        return items;
      });
    const videosIn = (folder: string | undefined) =>
      pages(
        folder
          ? `/me/projects/${encodeURIComponent(folder)}/videos?per_page=100&fields=${VIMEO_FIELDS}`
          : `/me/videos?per_page=100&fields=${VIMEO_FIELDS}`,
        VimeoVideoWire,
      );

    return {
      tagValue: asIs,
      list: (folder) =>
        Effect.gen(function* () {
          const folders = (yield* pages("/me/projects?per_page=100", VimeoFolderWire)).map(vimeoFolder);
          if (folder) {
            const videos = yield* videosIn(folder);
            return {
              folders: folders.filter((each) => each.id === folder),
              videos: videos.map((video) => vimeoVideo(video, folder)),
            };
          }
          // Every folder's videos, then the rest: a video in a folder lands in its collection.
          const filed = new Map<string, string>();
          for (const each of folders) {
            for (const video of yield* videosIn(each.id)) filed.set(video.uri, each.id);
          }
          const videos = yield* videosIn(undefined);
          return { folders, videos: videos.map((video) => vimeoVideo(video, filed.get(video.uri) ?? null)) };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const details = yield* found(
            "Vimeo",
            { url: `${VIMEO}/videos/${encodeURIComponent(video.id)}?fields=${VIMEO_FIELDS},files`, headers },
            VimeoVideoWire,
            hint,
          );
          return details && vimeoDownload(details);
        }),
    } satisfies Adapter;
  });

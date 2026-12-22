/** Vimeo: a token's videos, and its projects as folders. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect, type Schema } from "effect";
import { VimeoFolderWire, VimeoPage, VimeoVideoWire, vimeoDownload, vimeoFolder, vimeoVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

const VIMEO = "https://api.vimeo.com";
const VIMEO_FIELDS = "uri,name,description,tags,duration,width,height,download";
/** `42`, or an unlisted video's `42:abc123`: sent as it is, since Vimeo doesn't take an encoded colon. */
const VIMEO_ID = /^\d+(?::[a-z0-9]+)?$/i;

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
          ? `/me/projects/${folder}/videos?per_page=100&fields=${VIMEO_FIELDS}`
          : `/me/videos?per_page=100&fields=${VIMEO_FIELDS}`,
        VimeoVideoWire,
      );

    return {
      tagValue: asIs,
      list: (folder) =>
        Effect.gen(function* () {
          if (folder && !VIMEO_ID.test(folder)) {
            return yield* new CommandInputError({
              message: `"${folder}" isn't a Vimeo folder id`,
              hint: "It's the number in the folder's URL; `bunny stream import preview` lists them.",
            });
          }
          const folders = (yield* pages("/me/projects?per_page=100", VimeoFolderWire)).map(vimeoFolder);
          if (folder) {
            const videos = yield* videosIn(folder);
            return {
              folders: folders.filter((each) => each.id === folder),
              videos: videos.map((video) => vimeoVideo(video, folder)),
            };
          }
          // Every folder's videos, then the rest: a video in a folder lands in its collection.
          const filed = new Map<string, SourceVideo>();
          for (const each of folders) {
            for (const video of yield* videosIn(each.id)) {
              if (!filed.has(video.uri)) filed.set(video.uri, vimeoVideo(video, each.id));
            }
          }
          const mine = yield* videosIn(undefined);
          const uris = new Set(mine.map((video) => video.uri));
          return {
            folders,
            videos: [
              ...mine.map((video) => vimeoVideo(video, filed.get(video.uri)?.folder ?? null)),
              // A folder can hold videos `/me/videos` leaves out (a team member's).
              ...[...filed].flatMap(([uri, video]) => (uris.has(uri) ? [] : [video])),
            ],
          };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const details = yield* found(
            "Vimeo",
            { url: `${VIMEO}/videos/${video.id}?fields=${VIMEO_FIELDS},files`, headers },
            VimeoVideoWire,
            hint,
          );
          return details && vimeoDownload(details);
        }),
    } satisfies Adapter;
  });

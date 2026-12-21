/** Wistia: an account's videos, and its projects as folders. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import { WistiaMediaWire, WistiaProjectWire, wistiaDownload, wistiaVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

const WISTIA = "https://api.wistia.com/v1";

export const wistia = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.map(authHeaders(spec.auth, input), (headers) => {
    const hint = "Create an API token that can read all data under Account > API Access in Wistia.";
    const pages = <S extends Schema.Top>(path: string, item: S) =>
      Effect.gen(function* () {
        const items: Array<S["Type"]> = [];
        for (let page = 1; ; page++) {
          const join = path.includes("?") ? "&" : "?";
          const answer = yield* call(
            "Wistia",
            { url: `${WISTIA}${path}${join}page=${page}&per_page=100`, headers },
            hint,
          );
          const got = yield* json("Wistia", answer, Schema.Array(item));
          items.push(...got);
          if (got.length < 100) break;
        }
        return items;
      });
    return {
      tagValue: asIs,
      list: (folder) =>
        Effect.gen(function* () {
          const projects = yield* pages("/projects.json", WistiaProjectWire);
          const chosen = folder ? projects.filter((project) => project.hashedId === folder) : projects;
          if (folder && chosen.length === 0) {
            return yield* new CommandInputError({
              message: `No Wistia project ${folder}`,
              hint: "Use the project's hashed id, as its Wistia URL shows it.",
            });
          }
          const videos: SourceVideo[] = [];
          for (const project of chosen) {
            const medias = yield* pages(
              `/medias.json?project_id=${project.id}&sort_by=created&sort_direction=1`,
              WistiaMediaWire,
            );
            videos.push(
              ...medias.filter((media) => media.type === "Video").map((media) => wistiaVideo(media, project.hashedId)),
            );
          }
          return {
            folders: chosen.map((project) => ({ id: project.hashedId, name: project.name ?? project.hashedId })),
            videos,
          };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const media = yield* found(
            "Wistia",
            { url: `${WISTIA}/medias/${encodeURIComponent(video.id)}.json`, headers },
            WistiaMediaWire,
            hint,
          );
          if (media?.status && media.status !== "ready") {
            return yield* new CommandInputError({ message: `Wistia says it's ${media.status}, not ready to download` });
          }
          return media && wistiaDownload(media);
        }),
    } satisfies Adapter;
  });

/** Mux: an environment's assets. */
import type { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import { MuxList, MuxOne, muxDownload, muxImportable, muxVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

const MUX = "https://api.mux.com/video/v1";

export const mux = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.gen(function* () {
    const headers = yield* authHeaders(spec.auth, input);
    const hint = "Create an access token with Mux Video read at https://dashboard.mux.com/settings/access-tokens.";
    return {
      tagValue: asIs,
      list: () =>
        Effect.gen(function* () {
          const videos: SourceVideo[] = [];
          let cursor: string | undefined;
          for (let page = 1; ; page++) {
            const query = cursor ? `limit=100&cursor=${encodeURIComponent(cursor)}` : `limit=100&page=${page}`;
            const answer = yield* call("Mux", { url: `${MUX}/assets?${query}`, headers }, hint);
            const list = yield* json("Mux", answer, MuxList);
            const items = list.data ?? [];
            videos.push(...items.filter(muxImportable).map(muxVideo));
            if (items.length < 100) break;
            cursor = list.next_cursor || undefined;
          }
          return { folders: [], videos };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const asset = yield* found(
            "Mux",
            { url: `${MUX}/assets/${encodeURIComponent(video.id)}`, headers },
            MuxOne,
            hint,
          );
          return asset && muxDownload(asset.data);
        }),
    } satisfies Adapter;
  });

/** JW Player: a property's media, downloaded through its public delivery API. */
import type { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import { JwDelivery, JwList, JwMediaWire, jwDownload, jwVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, required, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

export const jwplayer = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.gen(function* () {
    const headers = yield* authHeaders(spec.auth, input);
    const site = yield* required(input, "jwplayerSite");
    const base = `https://api.jwplayer.com/v2/sites/${encodeURIComponent(site)}`;
    const hint = "Both the v2 API key and the site id are at https://dashboard.jwplayer.com.";
    return {
      tagValue: asIs,
      list: () =>
        Effect.gen(function* () {
          const videos: SourceVideo[] = [];
          for (let page = 1, read = 0; ; page++) {
            const answer = yield* call(
              "JW Player",
              { url: `${base}/media/?page=${page}&page_length=1000&sort=created:asc`, headers },
              hint,
            );
            const list = yield* json("JW Player", answer, JwList);
            const items = list.media ?? [];
            read += items.length;
            videos.push(...items.filter((media) => media.status === "ready").map(jwVideo));
            if (items.length < 1000 || read >= (list.total ?? 0)) break;
          }
          return { folders: [], videos };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const media = yield* found(
            "JW Player",
            { url: `${base}/media/${encodeURIComponent(video.id)}/`, headers },
            JwMediaWire,
            hint,
          );
          if (!media) return undefined;
          // The delivery API is public: it lists the renditions Stream can fetch.
          const delivery = yield* found(
            "JW Player",
            { url: `https://cdn.jwplayer.com/v2/media/${encodeURIComponent(video.id)}` },
            JwDelivery,
            "This property may sign its URLs: turn URL signing off in the JW Player dashboard, then run the import again.",
          );
          return delivery && jwDownload(media, delivery);
        }),
    } satisfies Adapter;
  });

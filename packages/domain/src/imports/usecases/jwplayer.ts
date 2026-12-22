/** JW Player: a property's media, downloaded through its public delivery API. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Clock, Effect } from "effect";
import { Progress } from "../../kernel/ports/index.ts";
import { JwDelivery, JwList, JwMediaWire, jwDownload, jwVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, required, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

/** A query answers with at most this many media, however it's paged. */
const QUERY_CAP = 10_000;
/** Before any JW Player account existed. */
const EPOCH = Date.UTC(2005, 0, 1);

/** `created` ranges take UTC seconds without a zone. */
const jwDate = (millis: number) => new Date(millis).toISOString().slice(0, 19);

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
          const videos = new Map<string, SourceVideo>();
          // Oldest first by creation time, halving any window that reaches the cap.
          const windows: Array<readonly [from: number, to: number]> = [
            [EPOCH, (yield* Clock.currentTimeMillis) + 86_400_000],
          ];
          for (let window = windows.shift(); window; window = windows.shift()) {
            const [from, to] = window;
            const created = encodeURIComponent(`created:[${jwDate(from)} TO ${jwDate(to)}]`);
            for (let page = 1, read = 0; ; page++) {
              const answer = yield* call(
                "JW Player",
                { url: `${base}/media/?q=${created}&page=${page}&page_length=1000&sort=created:asc`, headers },
                hint,
              );
              const list = yield* json("JW Player", answer, JwList);
              const total = list.total ?? 0;
              if (page === 1 && total >= QUERY_CAP) {
                // Both ends are included, to the second, so the halves don't overlap.
                if (to - from >= 2000) {
                  const middle = from + Math.floor((to - from) / 2000) * 1000;
                  windows.unshift([from, middle], [middle + 1000, to]);
                  break;
                }
                yield* (yield* Progress).report({
                  _tag: "Noted",
                  message: `JW Player has ${total} media created in one second: only the first ${QUERY_CAP} can be listed`,
                });
              }
              const items = list.media ?? [];
              read += items.length;
              for (const media of items) if (media.status === "ready") videos.set(media.id, jwVideo(media));
              if (items.length < 1000 || read >= total) break;
            }
          }
          return { folders: [], videos: [...videos.values()] };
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
          const listed = jwDownload(media);
          if (listed) return listed;
          // The delivery API is public, and has the renditions the management API leaves out.
          const delivery = yield* found(
            "JW Player",
            { url: `https://cdn.jwplayer.com/v2/media/${encodeURIComponent(video.id)}` },
            JwDelivery,
          ).pipe(
            Effect.catchTag("CommandInputError", () =>
              Effect.fail(
                new CommandInputError({
                  message:
                    "JW Player refused the download: turn URL signing off for the property in its dashboard, then import again",
                }),
              ),
            ),
          );
          return delivery && jwDownload(media, delivery);
        }),
    } satisfies Adapter;
  });

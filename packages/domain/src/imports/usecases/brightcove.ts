/** Brightcove: an account's videos, and its folders, with a client-credentials token. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Clock, Effect, Ref, Schema, Semaphore } from "effect";
import {
  BrightcoveFolderWire,
  BrightcoveSources,
  BrightcoveToken,
  BrightcoveVideoWire,
  brightcoveDownload,
  brightcoveVideo,
} from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, bearer, required, type SourceInput } from "./adapter.ts";
import { call, json } from "./http.ts";

export const brightcove = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.gen(function* () {
    // The client's id and secret, as basic auth, buy a bearer token.
    const client = yield* authHeaders(spec.auth, input);
    const account = yield* required(input, "brightcoveAccount");
    const base = `https://cms.api.brightcove.com/v1/accounts/${encodeURIComponent(account)}`;
    const hint = "Create an OAuth client with CMS video read at https://studio.brightcove.com/admin/oauthclient.";
    const token = yield* Ref.make<{ readonly value: string; readonly until: number } | undefined>(undefined);
    // A client-credentials token, kept until 30 seconds before it expires.
    const one = yield* Semaphore.make(1);
    const authorized = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const held = yield* Ref.get(token);
      if (held && held.until > now) return bearer(held.value);
      const answer = yield* call(
        "Brightcove",
        {
          method: "POST",
          url: "https://oauth.brightcove.com/v4/access_token",
          headers: { ...client, "Content-Type": "application/x-www-form-urlencoded" },
          body: "grant_type=client_credentials",
          readOnly: true,
        },
        hint,
      ).pipe(
        Effect.catchTag("ApiRejected", (error) =>
          Effect.fail(
            error.status === 400
              ? new CommandInputError({ message: "Brightcove refused the credentials (HTTP 400)", hint })
              : error,
          ),
        ),
      );
      const got = yield* json("Brightcove", answer, BrightcoveToken);
      yield* Ref.set(token, { value: got.access_token, until: now + ((got.expires_in ?? 300) - 30) * 1000 });
      return bearer(got.access_token);
    }).pipe(one.withPermits(1));
    const get = (path: string, missingOk = false) =>
      Effect.flatMap(authorized, (headers) => call("Brightcove", { url: `${base}${path}`, headers, missingOk }, hint));
    const videosIn = (folder: string | undefined) =>
      Effect.gen(function* () {
        const path = folder ? `/folders/${encodeURIComponent(folder)}/videos` : "/videos";
        const videos: Array<typeof BrightcoveVideoWire.Type> = [];
        for (let offset = 0; ; offset += 100) {
          const items =
            (yield* json(
              "Brightcove",
              yield* get(`${path}?limit=100&offset=${offset}&sort=created_at`),
              Schema.NullOr(Schema.Array(BrightcoveVideoWire)),
            )) ?? [];
          videos.push(...items.filter((video) => video.state === "ACTIVE"));
          if (items.length < 100) break;
        }
        return videos;
      });
    return {
      tagValue: asIs,
      list: (folder) =>
        Effect.gen(function* () {
          const folders =
            (yield* json("Brightcove", yield* get("/folders"), Schema.NullOr(Schema.Array(BrightcoveFolderWire)))) ??
            [];
          if (folder) {
            return {
              folders: folders
                .filter((each) => each.id === folder)
                .map((each) => ({ id: each.id, name: each.name ?? each.id })),
              videos: (yield* videosIn(folder)).map((video) => brightcoveVideo(video, folder)),
            };
          }
          const filed = new Map<string, SourceVideo>();
          for (const each of folders) {
            for (const video of yield* videosIn(each.id)) {
              if (!filed.has(video.id)) filed.set(video.id, brightcoveVideo(video, each.id));
            }
          }
          const all = yield* videosIn(undefined);
          const ids = new Set(all.map((video) => video.id));
          return {
            folders: folders.map((each) => ({ id: each.id, name: each.name ?? each.id })),
            videos: [
              ...all.map((video) => brightcoveVideo(video, filed.get(video.id)?.folder ?? null)),
              ...[...filed.values()].filter((video) => !ids.has(video.id)),
            ],
          };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const answer = yield* get(`/videos/${encodeURIComponent(video.id)}`, true);
          if (answer.status === 404) return undefined;
          const details = yield* json("Brightcove", answer, BrightcoveVideoWire);
          const sources = yield* json(
            "Brightcove",
            yield* get(`/videos/${encodeURIComponent(video.id)}/sources`),
            Schema.NullOr(BrightcoveSources),
          );
          const download = brightcoveDownload(details, sources ?? []);
          return (
            download ??
            (yield* new CommandInputError({
              message: "it has no https MP4 rendition: add one to its ingest profile in Brightcove, then import again",
            }))
          );
        }),
    } satisfies Adapter;
  });

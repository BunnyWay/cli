/** Cloudflare Stream: an account's videos, each fetched as an MP4 it makes on request. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Duration, Effect, Option } from "effect";
import { Progress } from "../../kernel/ports/index.ts";
import { waitFor } from "../../kernel/wait.ts";
import { CloudflareDownloads, CloudflareList, CloudflareOne, cloudflareDetails, cloudflareVideo } from "../mapping.ts";
import type { SourceSpec, SourceVideo } from "../model.ts";
import { type Adapter, asIs, authHeaders, required, type SourceInput } from "./adapter.ts";
import { call, found, json } from "./http.ts";

export const cloudflare = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.gen(function* () {
    const headers = yield* authHeaders(spec.auth, input);
    const account = yield* required(input, "cloudflareAccount");
    const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/stream`;
    const hint = "Create an API token with Stream:Edit at https://dash.cloudflare.com/profile/api-tokens.";
    const downloadOf = (uid: string) =>
      Effect.map(
        found("Cloudflare Stream", { url: `${base}/${uid}/downloads`, headers }, CloudflareDownloads, hint),
        (downloads) => downloads?.result?.default ?? undefined,
      );
    return {
      tagValue: asIs,
      list: () =>
        Effect.gen(function* () {
          const seen = new Set<string>();
          const videos: SourceVideo[] = [];
          let after: string | undefined;
          for (;;) {
            const query = `limit=1000&asc=true${after ? `&after=${encodeURIComponent(after)}` : ""}`;
            const answer = yield* call("Cloudflare Stream", { url: `${base}?${query}`, headers }, hint);
            const items = (yield* json("Cloudflare Stream", answer, CloudflareList)).result ?? [];
            let added = 0;
            for (const video of items) {
              if (seen.has(video.uid)) continue;
              seen.add(video.uid);
              added++;
              if (video.readyToStream) videos.push(cloudflareVideo(video));
            }
            const last = items.at(-1)?.created;
            if (items.length < 1000 || !last) break;
            // Paged by creation time, to the second: a full page with nothing new can't be paged past.
            if (added === 0) {
              yield* (yield* Progress).report({
                _tag: "Noted",
                message: `Over 1000 Cloudflare Stream videos were created at ${last}: those after it may be missing`,
              });
              break;
            }
            after = new Date(new Date(last).getTime() - 1000).toISOString();
          }
          return { folders: [], videos };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const uid = encodeURIComponent(video.id);
          const one = yield* found("Cloudflare Stream", { url: `${base}/${uid}`, headers }, CloudflareOne, hint);
          if (!one) return undefined;
          const details = one.result;
          if (details.requireSignedURLs) {
            return yield* new CommandInputError({
              message: `Cloudflare Stream video ${video.id} requires signed URLs, so Stream can't fetch it`,
              hint: "Turn off Require Signed URLs on it in Cloudflare Stream, then run the import again.",
            });
          }
          let ready = yield* downloadOf(uid);
          if (ready?.status !== "ready") {
            // Cloudflare makes an MP4 on request: ask, then wait for it.
            yield* call("Cloudflare Stream", { method: "POST", url: `${base}/${uid}/downloads`, headers }, hint).pipe(
              Effect.catchTag("ApiRejected", (error) => (error.status === 409 ? Effect.void : Effect.fail(error))),
            );
            const made = yield* waitFor({
              what: `Cloudflare Stream to make an MP4 of ${video.title}`,
              poll: () => downloadOf(uid),
              until: (now) => now?.status === "ready" || now?.status === "error",
              timeout: Duration.minutes(5),
              interval: Duration.seconds(5),
            });
            ready = Option.getOrUndefined(made);
          }
          if (ready?.status === "error") {
            return yield* new CommandInputError({
              message: `Cloudflare couldn't make an MP4 of it${ready.error ? `: ${ready.error}` : ""}`,
            });
          }
          return ready?.status === "ready" && ready.url ? { url: ready.url, ...cloudflareDetails(details) } : undefined;
        }),
    } satisfies Adapter;
  });

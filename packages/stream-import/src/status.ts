/**
 * Refresh a saved run against Bunny. Needs no source credentials: everything
 * a host wants to show about progress lives on the Bunny videos the run
 * created, so this is what a status command calls.
 */

import type { BunnyStream } from "./bunny-stream.ts";
import type { BunnyVideo } from "./bunny-types.ts";
import type { MigrationState, VideoMigration } from "./contracts.ts";
import {
  failureReason,
  isPermanentFailure,
  videoHealth,
} from "./source-index.ts";
import { parseBunnyDate } from "./time.ts";

/** Bunny gives no "stuck" signal, so this long at zero bytes is the best proxy for a fetch that silently died. */
export const DEFAULT_STALLED_AFTER_MS = 30 * 60_000;

/** The listing runs seconds behind, but a hand-off can itself wait on retries after `startedAt`. */
const MAYBE_UNLISTED_MS = 60 * 60_000;

/** Whether a video the listing lacks may only be too new for it, rather than deleted. */
export function maybeUnlisted(
  entry: Pick<VideoMigration, "status" | "startedAt">,
  now = Date.now(),
): boolean {
  return (
    entry.status !== "completed" &&
    Boolean(entry.startedAt) &&
    now - Date.parse(entry.startedAt as string) < MAYBE_UNLISTED_MS
  );
}

export interface RefreshOptions {
  stalledAfterMs?: number;
  /** Injected by tests. */
  now?: number;
}

export interface RefreshedMigration {
  state: MigrationState;
  /** The live Bunny record for every entry that has one, by GUID. */
  videos: Map<string, BunnyVideo>;
  /** GUIDs still processing with no bytes after `stalledAfterMs`. A hint for the host; only an opt-in `retryStalled` run re-imports them. */
  stalled: Set<string>;
}

/** Pull each queued entry's Bunny status into the state; the caller decides whether to save it. */
export async function refreshMigrationState(
  state: MigrationState,
  bunny: BunnyStream,
  options: RefreshOptions = {},
): Promise<RefreshedMigration> {
  const stalledAfterMs = options.stalledAfterMs ?? DEFAULT_STALLED_AFTER_MS;
  const now = options.now ?? Date.now();
  const byGuid = new Map<string, BunnyVideo>();
  for (const video of await bunny.listVideos()) {
    if (video.guid) byGuid.set(video.guid, video);
  }

  const videos = new Map<string, BunnyVideo>();
  const stalled = new Set<string>();
  for (const entry of state.videoMigrations) {
    if (!entry.bunnyVideoId) continue;
    const video =
      byGuid.get(entry.bunnyVideoId) ??
      (maybeUnlisted(entry, now)
        ? await bunny.getVideo(entry.bunnyVideoId)
        : null);
    if (!video) {
      // Only downgrade: a video that vanished after finishing is still an import that happened.
      if (entry.status !== "completed") {
        entry.status = "failed";
        entry.error = "Video no longer exists in Bunny";
      }
      continue;
    }
    videos.set(entry.bunnyVideoId, video);
    entry.encodeProgress = video.encodeProgress ?? entry.encodeProgress;
    switch (videoHealth(video)) {
      case "finished":
        entry.status = "completed";
        entry.error = null;
        entry.completedAt ??= new Date().toISOString();
        break;
      case "failed":
        entry.status = "failed";
        entry.error ??= failureReason(video);
        entry.permanent ||= isPermanentFailure(video);
        break;
      default: {
        if (entry.status === "completed") break;
        entry.status = "processing";
        if (isStalled(video, now, stalledAfterMs, entry.startedAt))
          stalled.add(entry.bunnyVideoId);
      }
    }
  }

  const statuses = state.videoMigrations.map((m) => m.status);
  state.status = statuses.includes("failed")
    ? "failed"
    : statuses.some((s) => s !== "completed")
      ? "in_progress"
      : "completed";
  state.updatedAt = new Date().toISOString();

  return { state, videos, stalled };
}

/** Still processing with no bytes this long after Bunny created it, the best proxy for a fetch that silently died. */
export function isStalled(
  video: BunnyVideo,
  now: number,
  stalledAfterMs = DEFAULT_STALLED_AFTER_MS,
  fallbackSince?: string | null,
): boolean {
  // Bunny's own creation time is the reference: an entry adopted from the index has no local startedAt.
  const since = video.dateUploaded ?? fallbackSince;
  return (
    videoHealth(video) === "processing" &&
    Boolean(since) &&
    (video.storageSize ?? 0) === 0 &&
    now - parseBunnyDate(since) > stalledAfterMs
  );
}

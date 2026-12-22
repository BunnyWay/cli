/**
 * The Stream API calls the engine makes, typed by hand: `openapi-fetch` with
 * the library's key, and an `ApiError` for every failed response.
 */
import createClient, { type Middleware } from "openapi-fetch";
import type {
  BunnyCollection,
  BunnyMetaTag,
  BunnyStatusModel,
  BunnyVideo,
} from "./bunny-types.ts";
import { ApiError } from "./errors.ts";

const STREAM_BASE_URL = "https://video.bunnycdn.com";

const STATUS_MESSAGES: Record<number, string> = {
  401: "Unauthorized. Check your API key.",
  403: "Forbidden. You don't have permission for this action.",
  404: "Not found.",
  500: "Internal server error.",
};

interface Json<T> {
  headers: Record<string, unknown>;
  content: { "application/json": T };
}

interface Operation<Path, Query, Body, Result> {
  parameters: { path: Path; query?: Query };
  requestBody?: { content: { "application/json": Body } };
  responses: { 200: Json<Result> };
}

interface Page<T> {
  totalItems?: number;
  currentPage?: number;
  itemsPerPage?: number;
  items?: T[] | null;
}

interface Paging {
  page?: number;
  itemsPerPage?: number;
}

type Library = { libraryId: number };
type Video = Library & { videoId: string };

/** The part of the Stream API the engine uses. */
export interface StreamPaths {
  "/library/{libraryId}/collections": {
    get: Operation<Library, Paging, never, Page<BunnyCollection>>;
    post: Operation<Library, never, { name: string }, BunnyCollection>;
  };
  "/library/{libraryId}/videos": {
    get: Operation<
      Library,
      Paging & { collection?: string },
      never,
      Page<BunnyVideo>
    >;
  };
  "/library/{libraryId}/videos/{videoId}": {
    get: Operation<Video, never, never, BunnyVideo>;
    post: Operation<
      Video,
      never,
      { title?: string; collectionId?: string; metaTags?: BunnyMetaTag[] },
      BunnyStatusModel
    >;
    delete: Operation<Video, never, never, BunnyStatusModel>;
  };
  "/library/{libraryId}/videos/fetch": {
    post: Operation<
      Library,
      { collectionId?: string },
      { url: string; title?: string; headers?: Record<string, string> },
      BunnyStatusModel
    >;
  };
}

export interface StreamClientOptions {
  /** The library's own API key, not the account's. */
  apiKey: string;
  userAgent?: string;
  baseUrl?: string;
}

/** A client for one library's videos and collections, to give to `BunnyStream`. */
export function createStreamClient(options: StreamClientOptions) {
  const client = createClient<StreamPaths>({
    baseUrl: options.baseUrl ?? STREAM_BASE_URL,
  });
  client.use(authMiddleware(options));
  return client;
}

function authMiddleware({
  apiKey,
  userAgent = "bunny-stream-import",
}: StreamClientOptions): Middleware {
  return {
    onRequest({ request }) {
      request.headers.set("AccessKey", apiKey);
      request.headers.set("User-Agent", userAgent);
      return request;
    },
    async onResponse({ response }) {
      const type = response.headers.get("content-type") ?? "";
      if (response.ok) {
        if (/json/i.test(type)) return undefined;
        const text = await response.clone().text();
        if (!text.trim()) return undefined;
        throw new ApiError(
          `The Stream API returned a non-JSON ${response.status} response; a proxy may be intercepting the request.`,
          response.status,
        );
      }

      const body = (await response
        .clone()
        .json()
        .catch(() => undefined)) as
        | { message?: unknown; Message?: unknown; title?: unknown }
        | undefined;
      const message = body?.message || body?.Message || body?.title;
      throw new ApiError(
        typeof message === "string"
          ? message
          : (STATUS_MESSAGES[response.status] ??
              `API request failed (${response.status}).`),
        response.status,
      );
    },
  };
}

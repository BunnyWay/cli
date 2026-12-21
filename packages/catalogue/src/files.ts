/**
 * The port to a storage zone's files: the Edge Storage API, next to `Api`.
 *
 * Why a second port: the Edge Storage API has its own spec and generated
 * client (`@bunny.net/api-client-effect-v4-storage`), but it authenticates
 * with each zone's own password at the zone's regional host, not with the
 * account key at api.bunny.net. `Api` holds one credential for a run, so the
 * zone's address travels with each call here instead. Business objects get
 * the address from the storage zone they already read (`connection`).
 *
 * - `filesLive`: the generated storage client, one per zone, over the run's
 *   HTTP transport (so `--verbose` and the test harness see these calls).
 * - `filesInMemory`: a map of paths to bytes, for tests without HTTP.
 *
 * Spec gap, fixed here and to be reported upstream: the spec declares the
 * directory as one `{path}` parameter, so the client encodes its slashes as
 * `%2F`, and the storage API reads `a%2Fb` as a different directory from
 * `a/b` (checked against the live API with a read-only listing). The live
 * adapter sends the slashes as they are.
 */

import { BunnyCredentials } from "@bunny.net/api-client-effect-v4-runtime";
import { BunnyStorage } from "@bunny.net/api-client-effect-v4-storage";
import { Context, Effect, Layer, Option, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { type ApiFailure, ApiRejected, toApiFailure } from "./failures.ts";

/** Where a zone's files are, and the password that opens them. */
export interface ZoneAddress {
  /** The storage API host for the zone's region: `storage.bunnycdn.com`, `ny.storage.bunnycdn.com`. */
  readonly hostname: string;
  readonly zone: string;
  readonly password: string;
}

/** One thing in a folder: a file, or a folder of its own. */
export interface FileEntry {
  /** Its name in the folder: `index.html`, `assets`. */
  readonly name: string;
  readonly directory: boolean;
  /** Bytes; 0 for a folder. */
  readonly size: number;
  /** When it last changed, as the storage API says (ISO 8601). */
  readonly changed?: string;
  /** The file's SHA-256, as the storage API keeps it (hex, upper case). */
  readonly checksum?: string;
}

/**
 * A file's bytes streamed from where they are (a large local file), with
 * its size for `Content-Length`. The stream is lazy: a dry run never runs
 * it, and a caller retrying a put runs it again from the start. The HTTP
 * layer never retries a streamed body itself.
 */
export interface StreamedBody {
  readonly size: number;
  readonly stream: Stream.Stream<Uint8Array, unknown>;
}

/** What a put sends: bytes in memory (small files, tests), or a stream. */
export type FileBody = Uint8Array | StreamedBody;

/** A body's size in bytes, without reading a stream. */
export const bodySize = (body: FileBody) => (body instanceof Uint8Array ? body.length : body.size);

/** A body's bytes, collected: for in-memory adapters and fakes, never for a live upload. */
export const collectBody = (body: FileBody): Effect.Effect<Uint8Array, unknown> =>
  body instanceof Uint8Array
    ? Effect.succeed(body)
    : Effect.map(Stream.runCollect(body.stream), (chunks) => {
        const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
        let at = 0;
        for (const chunk of chunks) {
          all.set(chunk, at);
          at += chunk.length;
        }
        return all;
      });

export interface FilesService {
  /**
   * Write a file. `sha256` (hex) makes the storage API check what it
   * received. A `StreamedBody` is sent as it's read, so memory stays
   * bounded whatever the file's size.
   */
  readonly put: (zone: ZoneAddress, path: string, body: FileBody, sha256?: string) => Effect.Effect<void, ApiFailure>;
  /** Read a file; none when it isn't there. */
  readonly get: (zone: ZoneAddress, path: string) => Effect.Effect<Option.Option<Uint8Array>, ApiFailure>;
  /** What's directly in a folder (`""` is the root). A folder that isn't there is empty. */
  readonly list: (zone: ZoneAddress, folder: string) => Effect.Effect<ReadonlyArray<FileEntry>, ApiFailure>;
  /** Delete a file, or a folder and everything under it when `path` ends in `/`. Never the root. */
  readonly remove: (zone: ZoneAddress, path: string) => Effect.Effect<void, ApiFailure>;
}

export class Files extends Context.Service<Files, FilesService>()("@bunny.net/catalogue/Files") {}

/** `deploys/abc/index.html` → the client's `{ path: "deploys/abc", fileName: "index.html" }`. */
const split = (path: string) => {
  const at = path.lastIndexOf("/");
  return at < 0 ? { path: "", fileName: path } : { path: path.slice(0, at), fileName: path.slice(at + 1) };
};

/** Slashes inside the directory go out as slashes, and an empty directory leaves no `//`. */
const unencodeSlashes = (client: HttpClient.HttpClient) =>
  client.pipe(
    HttpClient.mapRequest((request) => {
      const url = new URL(request.url);
      url.pathname = url.pathname.replace(/%2F/gi, "/").replace(/\/{2,}/g, "/");
      return HttpClientRequest.setUrl(request, url.toString());
    }),
  );

const OPERATION = {
  put: "storage.files.put",
  get: "storage.files.get",
  list: "storage.files.list",
  remove: "storage.files.delete",
} as const;

/** The storage API's error text (`{ "Message": "..." }`), as a reason. */
const reasonOf = (text: string) => {
  try {
    const parsed = JSON.parse(text) as { readonly Message?: unknown };
    if (typeof parsed.Message === "string") return parsed.Message;
  } catch {}
  return text.slice(0, 200);
};

/** `a/b/` or `/a/b` → `a/b`: the storage API's folder parameter, without slashes at either end. */
const folderParam = (folder: string) => folder.replace(/^\/+|\/+$/g, "");

/** The root can't be removed by accident: the storage API would empty the zone. */
const isRoot = (path: string) => /^\/*$/.test(path);

/** The generated storage client, built per zone over the run's transport. */
export const filesLive: Layer.Layer<Files, never, HttpClient.HttpClient> = Layer.effect(
  Files,
  Effect.gen(function* () {
    const http = unencodeSlashes(yield* HttpClient.HttpClient);
    const client = (zone: ZoneAddress) =>
      BunnyStorage.make({ baseUrl: `https://${zone.hostname}` }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provide(BunnyCredentials.layer(zone.password)),
      );

    const putBytes = (zone: ZoneAddress, path: string, bytes: Uint8Array, sha256?: string) =>
      Effect.gen(function* () {
        const storage = yield* client(zone);
        yield* storage.putStorageZoneNamePathFileName({
          path: { storageZoneName: zone.zone, ...split(path) },
          ...(sha256 ? { headers: { Checksum: sha256.toUpperCase() } } : {}),
          body: bytes,
        });
      }).pipe(Effect.mapError((error) => toApiFailure(error, OPERATION.put)));

    // A streamed body skips the generated client (it takes bytes) for the same PUT, sent as it's read.
    const putStreamed = (zone: ZoneAddress, path: string, body: StreamedBody, sha256?: string) =>
      Effect.gen(function* () {
        const name = [zone.zone, ...path.split("/")].map(encodeURIComponent).join("/");
        const request = HttpClientRequest.put(`https://${zone.hostname}/${name}`).pipe(
          HttpClientRequest.setHeaders({
            AccessKey: zone.password,
            ...(sha256 ? { Checksum: sha256.toUpperCase() } : {}),
          }),
          HttpClientRequest.bodyStream(body.stream, {
            contentType: "application/octet-stream",
            contentLength: body.size,
          }),
        );
        const response = yield* http.execute(request);
        if (response.status >= 300) {
          const text = yield* Effect.orElseSucceed(response.text, () => "");
          return yield* new ApiRejected({ operation: OPERATION.put, status: response.status, reason: reasonOf(text) });
        }
      }).pipe(
        Effect.scoped,
        Effect.mapError((error) => (error instanceof ApiRejected ? error : toApiFailure(error, OPERATION.put))),
      );

    return {
      put: (zone, path, body, sha256) =>
        body instanceof Uint8Array ? putBytes(zone, path, body, sha256) : putStreamed(zone, path, body, sha256),
      get: (zone, path) =>
        Effect.gen(function* () {
          const storage = yield* client(zone);
          const file = yield* storage.getStorageZoneNamePathFileName({
            path: { storageZoneName: zone.zone, ...split(path) },
          });
          return Option.some(new Uint8Array(file.value as ArrayBufferLike));
        }).pipe(
          Effect.mapError((error) => toApiFailure(error, OPERATION.get)),
          // A missing file's 404 body isn't the array the spec says, so it can arrive as drift: a 404 is a 404.
          Effect.catchIf(
            (failure) => (failure._tag === "ApiRejected" || failure._tag === "ApiDrift") && failure.status === 404,
            () => Effect.succeed(Option.none<Uint8Array>()),
          ),
        ),
      list: (zone, folder) =>
        Effect.gen(function* () {
          const storage = yield* client(zone);
          const listed = yield* storage.getStorageZoneNamePath({
            path: { storageZoneName: zone.zone, path: folderParam(folder) },
          });
          return listed.value.map(
            (entry): FileEntry => ({
              name: entry.ObjectName ?? "",
              directory: entry.IsDirectory === true,
              size: entry.IsDirectory ? 0 : (entry.Length ?? 0),
              ...(entry.LastChanged ? { changed: entry.LastChanged.toISOString() } : {}),
              ...(typeof entry.Checksum === "string" && entry.Checksum ? { checksum: entry.Checksum } : {}),
            }),
          );
        }).pipe(
          Effect.mapError((error) => toApiFailure(error, OPERATION.list)),
          // A folder that isn't there lists as empty, as an empty one does.
          Effect.catchIf(
            (failure) => (failure._tag === "ApiRejected" || failure._tag === "ApiDrift") && failure.status === 404,
            () => Effect.succeed([] as ReadonlyArray<FileEntry>),
          ),
        ),
      remove: (zone, path) =>
        isRoot(path)
          ? Effect.fail(
              new ApiRejected({ operation: OPERATION.remove, status: 400, reason: "Won't empty a whole zone" }),
            )
          : Effect.gen(function* () {
              const storage = yield* client(zone);
              // `a/b/` → folder `a/b` with no file name: the URL keeps its trailing slash, which deletes the folder.
              const folder = path.endsWith("/");
              yield* storage.deleteStorageZoneNamePathFileName({
                path: {
                  storageZoneName: zone.zone,
                  ...(folder ? { path: folderParam(path), fileName: "" } : split(path.replace(/^\/+/, ""))),
                },
              });
            }).pipe(Effect.mapError((error) => toApiFailure(error, OPERATION.remove))),
    };
  }),
);

/** The files a dry run would write, and delete, in order. */
export interface FilesPlan {
  readonly puts: Array<{ readonly zone: string; readonly path: string; readonly bytes: number }>;
  readonly removes: Array<{ readonly zone: string; readonly path: string }>;
}

export const makeFilesPlan = (): FilesPlan => ({ puts: [], removes: [] });

/** Whether a dry run would change any file. */
export const plansFiles = (plan: FilesPlan) => plan.puts.length > 0 || plan.removes.length > 0;

/**
 * The `Files` port for a dry run, over the port it wraps: reads go through
 * (a deploy reads the site's state as it would for real), writes are
 * recorded in `plan` and never sent.
 */
export const filesPlanning = (plan: FilesPlan): Layer.Layer<Files, never, Files> =>
  Layer.effect(
    Files,
    Effect.gen(function* () {
      const through = yield* Files;
      return {
        get: through.get,
        list: through.list,
        // Never reads the body: a streamed file stays unread in a dry run.
        put: (zone, path, body) =>
          Effect.sync(() => void plan.puts.push({ zone: zone.zone, path, bytes: bodySize(body) })),
        remove: (zone, path) => Effect.sync(() => void plan.removes.push({ zone: zone.zone, path })),
      };
    }),
  );

/**
 * A dry run's file writes as "would …" lines. Files two folders deep or more
 * are grouped by their first two (`deploys/<id>/`), so a thousand-file
 * deploy stays one line; the rest are listed, with how often.
 */
export const describeFilesPlan = (plan: FilesPlan): ReadonlyArray<string> => {
  const groups = new Map<string, { files: number; bytes: number; writes: number }>();
  for (const put of plan.puts) {
    const parts = put.path.split("/");
    const key = `${put.zone}/${parts.length > 2 ? `${parts.slice(0, 2).join("/")}/` : put.path}`;
    const group = groups.get(key) ?? { files: 0, bytes: 0, writes: 0 };
    groups.set(key, { files: group.files + 1, bytes: group.bytes + put.bytes, writes: group.writes + 1 });
  }

  return [
    ...[...groups].map(([key, group]) =>
      key.endsWith("/")
        ? `would upload ${group.files} files (${group.bytes} bytes) to ${key}`
        : `would write ${key}${group.writes > 1 ? ` (${group.writes} times)` : ""}`,
    ),
    ...plan.removes.map((remove) =>
      remove.path.endsWith("/")
        ? `would delete ${remove.zone}/${remove.path} and everything under it`
        : `would delete ${remove.zone}/${remove.path}`,
    ),
  ];
};

/** A recorded call to the in-memory files port. */
export interface FilesCall {
  readonly method: "put" | "get" | "list" | "remove";
  /** `zone/path`. */
  readonly key: string;
  /** A put whose body was streamed, not bytes in memory. */
  readonly streamed?: boolean;
}

/**
 * The port over a map keyed `zone/path`. `fail` makes a matching call fail
 * (a key, or a predicate), so a test can stop an upload part-way.
 * `checksums` (keyed the same) is what a listing says of each file's SHA-256,
 * as the storage API keeps it: seeded by a test, and set by each put that
 * sends one.
 */
export const filesInMemory = (
  store: Map<string, Uint8Array>,
  calls: Array<FilesCall> = [],
  fail?: (call: FilesCall) => ApiFailure | undefined,
  checksums: Map<string, string> = new Map(),
) =>
  Layer.succeed(Files, {
    put: (zone, path, body, sha256) => {
      const call: FilesCall = {
        method: "put",
        key: `${zone.zone}/${path}`,
        ...(body instanceof Uint8Array ? {} : { streamed: true }),
      };
      calls.push(call);
      const failure = fail?.(call);
      if (failure) return Effect.fail(failure);
      return collectBody(body).pipe(
        Effect.tap((bytes) =>
          Effect.sync(() => {
            store.set(call.key, bytes);
            if (sha256) checksums.set(call.key, sha256.toUpperCase());
            else checksums.delete(call.key);
          }),
        ),
        Effect.asVoid,
        Effect.mapError((error) => storageRejected("put", 400, `the body couldn't be read: ${String(error)}`)),
      );
    },
    get: (zone, path) => {
      const call: FilesCall = { method: "get", key: `${zone.zone}/${path}` };
      calls.push(call);
      const failure = fail?.(call);
      return failure ? Effect.fail(failure) : Effect.succeed(Option.fromNullishOr(store.get(call.key)));
    },
    list: (zone, folder) => {
      const prefix = `${zone.zone}/${folderParam(folder) ? `${folderParam(folder)}/` : ""}`;
      const call: FilesCall = { method: "list", key: prefix };
      calls.push(call);
      const failure = fail?.(call);
      if (failure) return Effect.fail(failure);
      const entries = new Map<string, FileEntry>();
      for (const [key, bytes] of store) {
        if (!key.startsWith(prefix)) continue;
        const [name = "", ...deeper] = key.slice(prefix.length).split("/");
        entries.set(
          name,
          deeper.length > 0
            ? { name, directory: true, size: 0 }
            : {
                name,
                directory: false,
                size: bytes.length,
                ...(checksums.has(key) ? { checksum: checksums.get(key) as string } : {}),
              },
        );
      }
      return Effect.succeed([...entries.values()]);
    },
    remove: (zone, path) => {
      const call: FilesCall = { method: "remove", key: `${zone.zone}/${path}` };
      calls.push(call);
      const failure = fail?.(call);
      if (failure) return Effect.fail(failure);
      if (isRoot(path)) return Effect.fail(storageRejected("remove", 400, "Won't empty a whole zone"));
      for (const key of [...store.keys()]) {
        if (path.endsWith("/") ? key.startsWith(call.key) : key === call.key) {
          store.delete(key);
          checksums.delete(key);
        }
      }
      return Effect.void;
    },
  });

/** A failure as the storage API sends it, for tests. */
export const storageRejected = (method: FilesCall["method"], status: number, reason: string) =>
  new ApiRejected({ operation: OPERATION[method], status, reason });

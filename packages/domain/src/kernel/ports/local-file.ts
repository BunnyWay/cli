/**
 * The port to a large local file, read a range at a time: a video an upload
 * sends in chunks, so memory stays bounded by the chunk, not the file.
 *
 * An action gets such a file from a `local: "ranges"` field: the interface
 * checks it's a file and hands over `{ path, name, size }` (`LocalFileRef`)
 * without reading it. The use case then reads `[offset, offset + length)`
 * as it needs, including again from wherever a resumed upload restarts.
 *
 * A directory's files arrive the same way (`{ path, files: [{ path, size }] }`,
 * stat'ed only), and an upload reads each when its turn comes: whole when
 * it's small, else as a stream (`uploadBody`), hashed as it's read
 * (`sha256`). So no upload holds more than a small file, whatever it sends.
 *
 * The path is the one the person gave; a use case reads only paths its
 * input holds. Reading changes nothing, so a dry run may read as a real run
 * would (an upload's dry run reads nothing at all).
 */
import type { FileBody } from "@bunny.net/catalogue";
import { Context, Data, Effect, Layer, Stream } from "effect";
import { Planning } from "./plan.ts";

/** The file couldn't be read: gone, changed, or not readable. */
export class LocalFileFailed extends Data.TaggedError("LocalFileFailed")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message() {
    return `Couldn't read ${this.path}: ${this.reason}`;
  }
}

export interface LocalFileService {
  /**
   * `length` bytes from `offset`, fewer only at the end of the file. A read
   * past the end is an empty array.
   */
  readonly read: (path: string, offset: number, length: number) => Effect.Effect<Uint8Array, LocalFileFailed>;
  /** The whole file as it's read, in pieces: lazy, opened only when run, and again each time it's run. */
  readonly stream: (path: string) => Stream.Stream<Uint8Array, LocalFileFailed>;
  /** The file's SHA-256 (hex, lower case), hashed as it's read: never whole in memory. */
  readonly sha256: (path: string) => Effect.Effect<string, LocalFileFailed>;
}

export class LocalFile extends Context.Service<LocalFile, LocalFileService>()("@bunny.net/domain/LocalFile") {}

/** Read a range through the port. */
export const readRange = (path: string, offset: number, length: number) =>
  LocalFile.use((file) => file.read(path, offset, length));

/** Bytes as lower-case hex. */
export const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** SHA-256 of bytes, or of text as UTF-8, in hex, with Web Crypto: the same on Node, Bun and Edge Scripting. */
export const sha256 = (data: string | Uint8Array) =>
  Effect.promise(() =>
    crypto.subtle.digest(
      "SHA-256",
      typeof data === "string" ? new TextEncoder().encode(data) : (data as Uint8Array<ArrayBuffer>),
    ),
  ).pipe(Effect.map(hex));

/** A file's SHA-256 through the port, hashed as it's read. */
export const hashFile = (path: string) => LocalFile.use((file) => file.sha256(path));

/** `dist` + `assets/a.js` → `dist/assets/a.js`: a directory ref's file, as `LocalFile` reads it. */
export const localPath = (dir: string, relative: string) =>
  dir === "." || dir === "" ? relative : `${dir.replace(/\/+$/, "")}/${relative}`;

/** Files up to this size are read whole for an upload; larger ones are streamed. */
export const STREAM_OVER = 4 * 1024 * 1024;

/**
 * What an upload sends for a local file: its bytes when it's small, else a
 * stream read as it's sent, so no upload holds more than a small file. In a
 * dry run nothing is read: the body is the (never run) stream.
 */
export const uploadBody = (path: string, size: number): Effect.Effect<FileBody, LocalFileFailed, LocalFile> =>
  Effect.gen(function* () {
    const file = yield* LocalFile;
    if ((yield* Planning) !== undefined || size > STREAM_OVER) return { size, stream: file.stream(path) };
    const bytes = yield* file.read(path, 0, size);
    if (bytes.length !== size)
      return yield* new LocalFileFailed({ path, reason: "it changed size since it was listed" });
    return bytes;
  });

/** How a test's `LocalFile` was read: a range, a stream (when it ran), or a hash. */
export interface RangeRead {
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly how?: "stream" | "hash";
}

/**
 * The port over files in memory, for tests: each read lands in `reads` (a
 * stream when it's run, not when it's made); a path it doesn't hold fails as
 * a missing file would.
 */
export const localFileInMemory = (files: ReadonlyMap<string, Uint8Array>, reads: Array<RangeRead> = []) => {
  const bytesOf = (path: string) => {
    const bytes = files.get(path);
    return bytes ? Effect.succeed(bytes) : Effect.fail(new LocalFileFailed({ path, reason: "no such file" }));
  };
  return Layer.succeed(LocalFile, {
    read: (path, offset, length) =>
      Effect.suspend(() => {
        reads.push({ path, offset, length });
        return Effect.map(bytesOf(path), (bytes) => bytes.slice(offset, offset + length));
      }),
    stream: (path) =>
      Stream.unwrap(
        Effect.suspend(() =>
          Effect.map(bytesOf(path), (bytes) => {
            reads.push({ path, offset: 0, length: bytes.length, how: "stream" });
            return Stream.make(bytes);
          }),
        ),
      ),
    sha256: (path) =>
      Effect.suspend(() =>
        Effect.flatMap(bytesOf(path), (bytes) => {
          reads.push({ path, offset: 0, length: bytes.length, how: "hash" });
          return sha256(bytes);
        }),
      ),
  });
};

/** Over another `LocalFile`, recording each read (the CLI's tests, over the real files). */
export const localFileRecording = (reads: Array<RangeRead>): Layer.Layer<LocalFile, never, LocalFile> =>
  Layer.effect(
    LocalFile,
    Effect.map(LocalFile, (inner) => ({
      read: (path: string, offset: number, length: number) =>
        Effect.suspend(() => {
          reads.push({ path, offset, length });
          return inner.read(path, offset, length);
        }),
      stream: (path: string) =>
        Stream.unwrap(
          Effect.sync(() => {
            reads.push({ path, offset: 0, length: -1, how: "stream" as const });
            return inner.stream(path);
          }),
        ),
      sha256: (path: string) =>
        Effect.suspend(() => {
          reads.push({ path, offset: 0, length: -1, how: "hash" });
          return inner.sha256(path);
        }),
    })),
  );

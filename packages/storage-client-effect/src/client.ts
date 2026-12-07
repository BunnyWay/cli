import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "@effect/platform";
import {
  type Cause,
  Effect,
  Either,
  Option,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import {
  type DownloadFailure,
  type ListFailure,
  type RemoveFailure,
  StorageClientAnswerUnread,
  type StorageClientFailure,
  StorageClientNotFound,
  StorageClientPathRefused,
  StorageClientRejected,
  StorageClientUnauthorized,
  StorageClientUnreachable,
  type UploadFailure,
} from "./failures.ts";
import { segmentRefusal, segmentsOf } from "./path.ts";

/** How much of a listing's body is read, in bytes. */
export const LISTING_LIMIT = 16 * 1024 * 1024;

/** One entry of a listing: the four fields the client reads. What else an entry holds is not decoded, so it cannot fail the read. */
const Entry = Schema.Struct({
  ObjectName: Schema.String,
  IsDirectory: Schema.Boolean,
  Length: Schema.Number,
  Checksum: Schema.NullOr(Schema.String),
});
export type StorageEntry = typeof Entry.Type;
const decodeListing = Schema.decodeUnknownEither(Schema.Array(Entry));

/**
 * The storage host answered with a success. **Accepted, not done**: which
 * 2xx it was and what it said are not read, since nothing says what they
 * should be. Whoever needs to know a file is there lists it.
 */
export interface Accepted {
  readonly _tag: "Accepted";
}
const accepted: Accepted = { _tag: "Accepted" };

export interface StorageClientOptions {
  /** The host. One of `regions`, or a loopback address in a test. */
  readonly base: URL;
  /** The storage zone's name: the first segment of every path. */
  readonly zone: string;
  /** The zone's password, sent as the `AccessKey` header. */
  readonly accessKey: Redacted.Redacted<string>;
}

export interface StorageClient {
  /** The entries of one directory; none is the zone's root. */
  readonly list: (
    directory: Option.Option<string>,
  ) => Effect.Effect<ReadonlyArray<StorageEntry>, ListFailure>;
  /**
   * Send a file. `sha256` goes as the `Checksum` header, as it is given. A
   * body that fails while it is being sent is the upload's failure, as it
   * failed (a defect of it stays a defect): never a storage failure. A host
   * that answers without reading the body has answered: its answer stands.
   */
  readonly upload: <E>(
    path: string,
    body: Stream.Stream<Uint8Array, E>,
    options: { readonly sha256: string },
  ) => Effect.Effect<Accepted, E | UploadFailure>;
  /**
   * The bytes of one file, when they are at most `limit`. A longer body is
   * `StorageClientAnswerUnread`, and the read stops at the first chunk that
   * passes the limit. A file that is not there is `StorageClientNotFound`,
   * as a 404 is on every operation.
   */
  readonly download: (
    path: string,
    options: { readonly limit: number },
  ) => Effect.Effect<Uint8Array, DownloadFailure>;
  /** Delete one file. The directory form of a deletion cannot be sent: a path never ends with `/`. */
  readonly remove: (path: string) => Effect.Effect<Accepted, RemoveFailure>;
}

const CODE = /^[A-Z0-9_]{1,40}$/;

/** The system's or the runtime's code on what was thrown, bounded to a word; `UNKNOWN` for anything else. Nothing else of it is kept. */
const codeOf = (cause: unknown): string => {
  let at: unknown = cause;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof at !== "object" || at === null) break;
    if ("code" in at && typeof at.code === "string" && CODE.test(at.code)) {
      return at.code;
    }
    at = "cause" in at ? at.cause : undefined;
  }
  return "UNKNOWN";
};

const unreachable = (error: HttpClientError.HttpClientError) =>
  new StorageClientUnreachable({ code: codeOf(error.cause) });

const byStatus = (
  response: HttpClientResponse.HttpClientResponse,
): Either.Either<void, StorageClientFailure> => {
  const { status } = response;
  if (status >= 200 && status < 300) return Either.void;
  if (status === 401) return Either.left(new StorageClientUnauthorized());
  if (status === 404) return Either.left(new StorageClientNotFound());
  return Either.left(new StorageClientRejected({ status }));
};

/** The bytes of an answer's body, to at most `limit`; none when it is longer. The read stops at the first chunk that passes the limit. */
const boundedBody = (
  response: HttpClientResponse.HttpClientResponse,
  limit: number,
): Effect.Effect<Option.Option<Uint8Array>, HttpClientError.ResponseError> =>
  Effect.map(
    Stream.runFoldWhile(
      response.stream,
      { chunks: [] as Uint8Array[], length: 0 },
      (read) => read.length <= limit,
      (read, chunk) => {
        // One list, added to: a copy for every chunk would be quadratic against a host that sends small ones.
        read.chunks.push(chunk);
        return { chunks: read.chunks, length: read.length + chunk.length };
      },
    ),
    (read) => {
      // Written as "not within" so that a limit that is not a number reads nothing.
      if (!(read.length <= limit)) return Option.none();
      const bytes = new Uint8Array(read.length);
      let at = 0;
      for (const chunk of read.chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      return Option.some(bytes);
    },
  );

/**
 * A client for the files of one storage zone, over `HttpClient`.
 *
 * Unlike a generated client, the credential is an argument and not read
 * from context: which zone, and so which password, is known only at run
 * time. Redirects are followed by the transport, as for every request it
 * sends; the client adds and removes nothing for them.
 */
export const make = (
  options: StorageClientOptions,
): Effect.Effect<StorageClient, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    // No tracing span is made for a request: the platform records every request header on its span and hides only a fixed few, and `AccessKey` is not one of them.
    // Each answer is tied to a scope, so that one whose body is not read is closed when the operation ends and not when memory is collected.
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withTracerDisabledWhen(() => true),
      HttpClient.withScope,
    );

    /** The URL of a path in the zone, every segment encoded; `directory` ends it with `/`. */
    const urlOf = (
      path: Option.Option<string>,
      directory: boolean,
    ): Either.Either<string, StorageClientPathRefused> => {
      const zone = segmentRefusal(options.zone);
      if (zone !== undefined) {
        return Either.left(new StorageClientPathRefused({ reason: zone }));
      }
      const segments = Option.match(path, {
        onNone: () => Either.right<ReadonlyArray<string>>([]),
        onSome: segmentsOf,
      });
      if (Either.isLeft(segments)) {
        return Either.left(
          new StorageClientPathRefused({ reason: segments.left }),
        );
      }
      const encoded = [options.zone, ...segments.right]
        .map(encodeURIComponent)
        .join("/");
      return Either.right(
        `${options.base.origin}/${encoded}${directory ? "/" : ""}`,
      );
    };

    // The one place the zone's password is revealed: into the header that carries it.
    const keyed = HttpClientRequest.setHeader(
      "AccessKey",
      Redacted.value(options.accessKey),
    );

    const list: StorageClient["list"] = (directory) =>
      Effect.gen(function* () {
        const url = yield* urlOf(directory, true);
        const response = yield* http
          .execute(
            HttpClientRequest.get(url).pipe(
              keyed,
              HttpClientRequest.acceptJson,
            ),
          )
          .pipe(Effect.mapError(unreachable));
        yield* byStatus(response);
        const body = yield* boundedBody(response, LISTING_LIMIT).pipe(
          Effect.mapError(unreachable),
        );
        if (Option.isNone(body)) {
          return yield* Effect.fail(new StorageClientAnswerUnread());
        }
        const parsed = yield* Effect.try({
          try: (): unknown => JSON.parse(new TextDecoder().decode(body.value)),
          catch: () => new StorageClientAnswerUnread(),
        });
        const entries = decodeListing(parsed);
        // The parse error quotes what it could not read: nothing of it is kept.
        return yield* Either.isLeft(entries)
          ? Effect.fail(new StorageClientAnswerUnread())
          : Effect.succeed(entries.right);
      }).pipe(Effect.scoped);

    const upload: StorageClient["upload"] = <E>(
      path: string,
      body: Stream.Stream<Uint8Array, E>,
      { sha256 }: { readonly sha256: string },
    ) =>
      Effect.gen(function* () {
        const url = yield* urlOf(Option.some(path), false);
        // The transport reports a body that failed as its own failure to send. What the body failed with is recorded here as it happens, and is the answer.
        const failed = yield* Ref.make(Option.none<Cause.Cause<E>>());
        const watched = Stream.tapErrorCause(body, (cause) =>
          Ref.set(failed, Option.some(cause)),
        );
        const sent = yield* Effect.either(
          http.execute(
            HttpClientRequest.put(url).pipe(
              keyed,
              HttpClientRequest.setHeader("Checksum", sha256),
              HttpClientRequest.bodyStream(watched, {
                contentType: "application/octet-stream",
              }),
            ),
          ),
        );
        const ofBody = yield* Ref.get(failed);
        // As it ended: a failure of the body as that failure, a defect of it as a defect, never as storage that could not be reached.
        if (Option.isSome(ofBody)) return yield* Effect.failCause(ofBody.value);
        if (Either.isLeft(sent)) {
          return yield* Effect.fail(unreachable(sent.left));
        }
        yield* byStatus(sent.right);
        return accepted;
      }).pipe(Effect.scoped);

    const download: StorageClient["download"] = (path, { limit }) =>
      Effect.gen(function* () {
        const url = yield* urlOf(Option.some(path), false);
        const response = yield* http
          .execute(HttpClientRequest.get(url).pipe(keyed))
          .pipe(Effect.mapError(unreachable));
        yield* byStatus(response);
        const body = yield* boundedBody(response, limit).pipe(
          Effect.mapError(unreachable),
        );
        // Nothing of a body that is too long is kept, and the scope closes the answer.
        return yield* Option.isNone(body)
          ? Effect.fail(new StorageClientAnswerUnread())
          : Effect.succeed(body.value);
      }).pipe(Effect.scoped);

    const remove: StorageClient["remove"] = (path) =>
      Effect.gen(function* () {
        const url = yield* urlOf(Option.some(path), false);
        const response = yield* http
          .execute(HttpClientRequest.del(url).pipe(keyed))
          .pipe(Effect.mapError(unreachable));
        yield* byStatus(response);
        return accepted;
      }).pipe(Effect.scoped);

    return { list, upload, download, remove };
  });

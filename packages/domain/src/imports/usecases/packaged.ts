/**
 * A `@bunny.net/stream-import-<source>` package's adapter as one of ours.
 * The package knows the source's API; its requests go through `call`, so
 * the `Web` port, the retries, the notes and the failures are the same as
 * every other source's.
 */
import { ApiRejected, CommandInputError } from "@bunny.net/catalogue";
import { isHttpError, type SourceAdapter, type SourceContext, UserError } from "@bunny.net/stream-import/source";
import { Cause, Effect, Exit } from "effect";
import type { Web } from "../../kernel/ports/index.ts";
import { packageDownload, packageListing } from "../mapping.ts";
import { type Adapter, asIs } from "./adapter.ts";
import { call, type SourceFailure } from "./http.ts";

/** Carries a request's failure through the package's promises. */
class RequestFailed extends Error {
  readonly failure: SourceFailure;
  constructor(failure: SourceFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

const quiet = () => {};
const logger = { log: quiet, debug: quiet, info: quiet, success: quiet, warn: quiet, error: quiet, dim: quiet };

const failureOf = (label: string, error: unknown): SourceFailure => {
  if (error instanceof RequestFailed) return error.failure;
  if (error instanceof UserError) {
    return new CommandInputError({ message: error.message, ...(error.hint ? { hint: error.hint } : {}) });
  }
  return isHttpError(error)
    ? new ApiRejected({ operation: label, status: error.status, reason: error.message })
    : new ApiRejected({ operation: label, status: 200, reason: "an answer of an unexpected shape" });
};

export const fromPackage = (label: string, hint: string, make: (context: SourceContext) => SourceAdapter): Adapter => {
  const using = <A>(use: (adapter: SourceAdapter) => Promise<A>): Effect.Effect<A, SourceFailure, Web> =>
    Effect.flatMap(Effect.context<Web>(), (services) => {
      // Stops requests still in flight when one fails or the run is cancelled.
      const stop = new AbortController();
      const send: NonNullable<SourceContext["fetch"]> = async (url, init) => {
        const exit = await Effect.runPromiseExitWith(services)(
          call(
            label,
            {
              url: url.href,
              method: init.method === "POST" ? "POST" : "GET",
              headers: init.headers as Record<string, string>,
              ...(typeof init.body === "string" ? { body: init.body } : {}),
              missingOk: true,
            },
            hint,
          ),
          { signal: stop.signal },
        );
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause);
          throw exit.cause.reasons.some(Cause.isFailReason) ? new RequestFailed(error as SourceFailure) : error;
        }
        const { status, headers, body } = exit.value;
        return new Response(status === 204 ? null : new Uint8Array(body), {
          status,
          headers: { "content-type": "application/json", ...headers },
        });
      };
      // `call` has the timeout and the retries, so the package's own never apply.
      const adapter = make({ userAgent: "bunny.net", requestTimeout: 2 ** 31 - 1, logger, fetch: send });
      return Effect.tryPromise({ try: () => use(adapter), catch: (error) => failureOf(label, error) }).pipe(
        Effect.ensuring(Effect.sync(() => stop.abort())),
      );
    });

  return {
    tagValue: asIs,
    list: (folder) =>
      Effect.map(
        using((adapter) => adapter.listContent(folder ? { folderId: folder } : {})),
        packageListing,
      ),
    download: (video) =>
      Effect.map(
        using((adapter) => adapter.getDownloadInfo(video.id)),
        (info) => (info ? packageDownload(info) : undefined),
      ),
  };
};

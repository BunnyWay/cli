import { bunnyHttpClient, type TraceEvent } from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import type { Layer } from "effect";
import { logger } from "@/core/logger.ts";
import { VERSION } from "@/core/version.ts";

const unnamed = (contentType: string): string =>
  contentType || "no content-type";

/** One traced event as the `--verbose` line the CLI has always printed for it. */
export const traceLine = (event: TraceEvent): string => {
  switch (event.kind) {
    case "request":
      return `→ ${event.method} ${event.url}`;
    case "request-body":
      return `→ Body: ${JSON.stringify(event.body, null, 2)}`;
    case "request-body-skipped":
      return `→ Body (${unnamed(event.contentType)}): ${
        event.bytes === undefined
          ? "not logged"
          : `${event.bytes} bytes, not logged`
      }`;
    case "response":
      return `← ${event.status} ${event.statusText}`;
    case "response-body":
      return `← Body: ${JSON.stringify(event.body, null, 2)}`;
    case "response-text":
      return `← Body (${unnamed(event.contentType)}): ${event.preview}`;
    case "response-body-skipped":
      return `← Body (${unnamed(event.contentType)}): not logged`;
    case "body-not-shown":
      return `${event.side === "request" ? "→" : "←"} Body: not shown`;
  }
};

/**
 * The CLI's one `HttpClient`: its user agent, and under `--verbose` a line
 * per request and response, redacted by the kit before it gets here.
 */
export const httpLayer = (
  args: { readonly verbose: boolean },
  /** Property names a family keeps out of its `--verbose` bodies besides the secret-named ones. */
  withhold: ReadonlyArray<string> = [],
): Layer.Layer<HttpClient.HttpClient> =>
  bunnyHttpClient({
    userAgent: `bunny-cli/${VERSION}`,
    withhold,
    ...(args.verbose
      ? { trace: (event) => logger.debug(traceLine(event), true) }
      : {}),
  });

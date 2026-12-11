import type { Middleware } from "openapi-fetch";
import { ApiError } from "./errors.ts";

export interface ClientOptions {
  apiKey: string;
  /** Full base URL of this client's API; wins over `apiUrl`. */
  baseUrl?: string;
  /** Root of the bunny.net API; Database and Magic Containers append `/database` and `/mc`. */
  apiUrl?: string;
  verbose?: boolean;
  /** User-Agent header value (e.g. "bunny-cli/0.1.0"). Defaults to "bunnynet-api". */
  userAgent?: string;
  /** Debug logger callback. Called with request/response details when verbose is true. */
  onDebug?: (msg: string) => void;
}

/**
 * Conservative content-type check - `application/json`,
 * `application/problem+json`, `application/vnd.api+json`, anything
 * with a `+json` suffix. Falls back to a substring match so
 * `application/json; charset=utf-8` still counts.
 */
function looksLikeJson(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("application/json") ||
    lower.includes("+json") ||
    lower.includes("text/json")
  );
}

/**
 * Property names whose string values are secrets: API keys, zone passwords,
 * tokens, credentials, cookies, and any Authorization-style header.
 */
const SECRET_KEY_RE =
  /^(.*key|.*password|.*secret|.*token|.*credentials?|.*authorization.*|.*cookie)$/i;

const REDACTED = "[redacted]";
// Any scheme, not just http(s): SRT ingest URLs carry a stream key in their query.
const URL_SCHEME = /[a-z][a-z0-9+.-]*:\/\//i;
// A `name=value` pair in a bare query string, such as Stream Live's `playerQueryParameters`.
const QUERY_PARAM = /(^|[?&;#])([^=&?;#\s]+)=([^&;#\s]*)/g;

// A URL's query string is where pre-signed credentials live (X-Amz-Signature, bearer params), so it goes wholesale, as do any userinfo and fragment.
function redactUrl(token: string): string {
  const scheme = token.search(URL_SCHEME);
  if (scheme === -1) return token;
  const host = token.indexOf("//", scheme) + 2;
  let end = host;
  while (end < token.length && !"/?#".includes(token.charAt(end))) end++;
  const at = token.lastIndexOf("@", end - 1);
  const authority =
    at >= host ? `${REDACTED}${token.slice(at, end)}` : token.slice(host, end);
  const rest = token.slice(end);
  const cut = rest.search(/[?#]/);
  if (cut === -1) return `${token.slice(0, host)}${authority}${rest}`;
  // A fragment can carry a credential too (`#token=...`, an OAuth implicit grant).
  const hasQuery = rest.charAt(cut) === "?";
  const hasFragment = rest.includes("#", cut);
  const tail = `${hasQuery ? `?${REDACTED}` : ""}${hasFragment ? `#${REDACTED}` : ""}`;
  return `${token.slice(0, host)}${authority}${rest.slice(0, cut)}${tail}`;
}

/** Redact the values of secret-named parameters in a query string without a URL (`previewToken=...&expires=...`). */
function redactQueryParams(token: string): string {
  if (!token.includes("=")) return token;
  return token.replace(
    QUERY_PARAM,
    (pair, sep: string, name: string, value: string) =>
      value && SECRET_KEY_RE.test(name) ? `${sep}${name}=${REDACTED}` : pair,
  );
}

/**
 * Copy a parsed body with every secret-looking string value replaced.
 *
 * Verbose mode dumps request and response bodies, and those bodies carry real
 * credentials: a video library answers with its ApiKey, a storage zone with its
 * password, and a Stream fetch request with the origin's Authorization header.
 * Redacting is structural (by property name, and by parameter name inside a
 * query string) so it holds for shapes this code has never seen.
 */
export function redactSecrets(value: unknown, depth = 0): unknown {
  // Deeply nested or cyclic bodies are not worth walking; bail to a marker.
  if (depth > 8) return REDACTED;
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecrets(entry, depth + 1));
  }
  if (typeof value === "string")
    return value.replace(/\S+/g, (token) =>
      redactQueryParams(redactUrl(token)),
    );
  if (value === null || typeof value !== "object") return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" && SECRET_KEY_RE.test(key)) {
      out[key] = REDACTED;
      continue;
    }
    out[key] = redactSecrets(entry, depth + 1);
  }
  return out;
}

export const UNAUTHORIZED_MESSAGE = "Unauthorized. Check your API key.";
/** What an ApiError says for a 404 whose body explains nothing. */
export const NOT_FOUND_MESSAGE = "Not found.";

const STATUS_MESSAGES: Record<number, string> = {
  401: UNAUTHORIZED_MESSAGE,
  403: "Forbidden. You don't have permission for this action.",
  404: NOT_FOUND_MESSAGE,
  409: "Conflict. The resource already exists or is in use.",
  500: "Internal server error.",
};

/**
 * Extract a normalized error from a parsed response body.
 * Each entry handles one API error format; first match wins.
 */
const extractors: Array<
  (
    body: any,
  ) => { message: string; field?: string; validationErrors?: any[] } | null
> = [
  // RFC 7807 ErrorDetails (Magic Containers)
  (b) =>
    b?.detail || b?.title
      ? { message: b.detail || b.title, validationErrors: b.errors }
      : null,

  // ApiErrorData (Core / Compute)
  (b) =>
    b?.Message ? { message: b.Message, field: b.Field ?? undefined } : null,

  // StatusModel (Stream): lowercase `message`, which the Core extractor above misses.
  // Stream Live puts the actual reason in `data` (a list of strings) under a generic
  // `message` ("Invalid request"), so the reasons win when present.
  (b) => {
    // One reason per failing item can repeat (two outputs whose hosts don't resolve), so each is said once.
    const reasons = Array.isArray(b?.data)
      ? [
          ...new Set(
            (b.data as unknown[])
              .filter((entry): entry is string => typeof entry === "string")
              .map((entry) => entry.trim())
              .filter(Boolean),
          ),
        ]
      : [];
    if (reasons.length > 0) return { message: reasons.join(" ") };
    return typeof b?.message === "string" && b.message
      ? { message: b.message }
      : null;
  },
];

/** Longest plain-text error body used verbatim as the error message. */
const MAX_TEXT_ERROR = 300;

/** `text` with whitespace collapsed, or null when empty or too long to be a message. */
function shortText(text: string): string | null {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized && normalized.length <= MAX_TEXT_ERROR ? normalized : null;
}

/**
 * A short `text/plain` error body, such as Stream's "Invalid thumbnail file size.",
 * or null. HTML (proxy error pages) and long bodies fall back to the status message.
 */
async function plainTextError(response: Response): Promise<string | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("text/plain")) return null;
  try {
    return shortText(await response.clone().text());
  } catch {
    return null;
  }
}

/**
 * Shared openapi-fetch middleware for all bunny.net API clients.
 *
 * **Request**: Injects `AccessKey` and `User-Agent` headers.
 *
 * **Response**: Intercepts non-OK responses and throws {@link ApiError},
 * normalizing the two different error formats used across bunny.net APIs:
 *
 * - **Core / Compute** use `ApiErrorData` (`{ ErrorKey, Field, Message }`).
 *   Only 400 responses have a JSON body; 401/404/500 are empty.
 * - **Magic Containers** use RFC 7807 (`{ title, status, detail, errors[] }`).
 *   All error status codes have a JSON body.
 *
 * Command handlers never need to check `response.ok` or parse error bodies:
 * a failed request throws before it reaches handler code.
 */

export function authMiddleware(options: ClientOptions): Middleware {
  const {
    apiKey,
    verbose = false,
    userAgent = "bunnynet-api",
    onDebug,
  } = options;
  const debug = verbose && onDebug ? onDebug : undefined;

  return {
    async onRequest({ request }) {
      request.headers.set("AccessKey", apiKey);
      request.headers.set("User-Agent", userAgent);

      if (debug) {
        debug(`→ ${request.method} ${redactSecrets(request.url)}`);
        if (request.body) {
          const contentType = request.headers.get("content-type") ?? "";
          if (looksLikeJson(contentType)) {
            const cloned = request.clone();
            try {
              const body = await cloned.json();
              debug(`→ Body: ${JSON.stringify(redactSecrets(body), null, 2)}`);
            } catch {}
          } else {
            // Never read a non-JSON body: a binary upload would be buffered in full just to be logged.
            const length = request.headers.get("content-length");
            debug(
              `→ Body (${contentType || "no content-type"}): ${
                length ? `${length} bytes, not logged` : "not logged"
              }`,
            );
          }
        }
      }

      return request;
    },
    async onResponse({ response, options }) {
      if (debug) {
        const cloned = response.clone();
        debug(`← ${response.status} ${response.statusText}`);
        const contentType = response.headers.get("content-type") ?? "";
        if (looksLikeJson(contentType)) {
          try {
            const body = await cloned.json();
            debug(`← Body: ${JSON.stringify(redactSecrets(body), null, 2)}`);
          } catch {}
        } else {
          // Non-JSON body - surface the raw text (truncated) so the
          // caller can see what arrived instead of getting nothing.
          try {
            const text = await cloned.text();
            const preview = text.length > 500 ? `${text.slice(0, 500)}…` : text;
            debug(`← Body (${contentType || "no content-type"}): ${preview}`);
          } catch {}
        }
      }

      // openapi-fetch only JSON.parses the body when parseAs is "json" (its
      // default). Callers that fetch downloads opt out via parseAs: "text"
      // (etc.), so a non-JSON body is expected there and passes through. A
      // non-JSON body on a JSON call is almost always a CDN / proxy / captive
      // portal serving an HTML error page with a 200 status; surface that as
      // a clear ApiError instead of letting openapi-fetch crash on JSON.parse.
      if (response.ok) {
        const parseAs = options?.parseAs ?? "json";
        const contentType = response.headers.get("content-type") ?? "";
        if (parseAs === "json" && !looksLikeJson(contentType)) {
          const text = await response.clone().text();
          if (text.trim().length > 0) {
            const preview = text.length > 200 ? `${text.slice(0, 200)}…` : text;
            throw new ApiError(
              `API returned a non-JSON ${response.status} response (content-type: ${contentType || "unset"}). ` +
                "This usually means an intermediate proxy or CDN is intercepting the request. " +
                `Body starts with: ${preview.replace(/\s+/g, " ").trim()}`,
              response.status,
            );
          }
        }
        return;
      }

      let body: any = null;
      try {
        body = await response.clone().json();
      } catch {
        // No JSON body (Core/Compute return empty bodies for 401/404/500)
      }

      const extracted =
        body &&
        typeof body === "object" &&
        extractors.reduce<ReturnType<(typeof extractors)[0]>>(
          (found, fn) => found ?? fn(body),
          null,
        );

      // Only client errors: a 401 keeps its key hint, and a 5xx text body may be a stack trace.
      // The text is a text/plain body, or a JSON body that is a bare string
      // (Stream Live's 422 when a thumbnail URL can't be fetched).
      const usesText =
        !extracted &&
        (!body || typeof body === "string") &&
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 401;
      const text = !usesText
        ? null
        : typeof body === "string"
          ? shortText(body)
          : await plainTextError(response);

      throw new ApiError(
        extracted?.message ??
          text ??
          STATUS_MESSAGES[response.status] ??
          `API request failed (${response.status}).`,
        response.status,
        extracted?.field,
        extracted?.validationErrors,
      );
    },
  };
}

/** Resolve the base URL of a client served from the bunny.net API. */
export function resolveBaseUrl(
  options: Pick<ClientOptions, "baseUrl" | "apiUrl">,
  prefix = "",
): string {
  return (
    options.baseUrl ??
    `${(options.apiUrl || "https://api.bunny.net").replace(/\/+$/, "")}${prefix}`
  );
}

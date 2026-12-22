/** The Magic Containers API calls the SDK makes: `fetch`, the API key, and a readable error. */
import { SandboxError } from "./errors.ts";

const BASE_URL = "https://api.bunny.net/mc";

const STATUS_MESSAGES: Record<number, string> = {
  401: "Unauthorized. Check your API key.",
  403: "Forbidden. You don't have permission for this action.",
  404: "Not found.",
  409: "Conflict. The resource already exists or is in use.",
  500: "Internal server error.",
};

export interface McClientOptions {
  apiKey: string;
  baseUrl?: string;
  onDebug?: (msg: string) => void;
}

/** Sends one request and resolves with its parsed body, or undefined for an empty one. */
export type McClient = <T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<T | undefined>;

export function createMcClient(options: McClientOptions): McClient {
  const baseUrl = (options.baseUrl ?? BASE_URL).replace(/\/+$/, "");

  return async <T>(method: string, path: string, body?: unknown) => {
    // Bodies stay out of the debug lines: they carry the agent token and the user's environment.
    options.onDebug?.(`→ ${method} ${path}`);
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        AccessKey: options.apiKey,
        "User-Agent": "bunny-sandbox-sdk",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    options.onDebug?.(`← ${response.status} ${response.statusText}`);

    const text = await response.text();
    let parsed: unknown;
    let isJson = true;
    try {
      parsed = text.trim() ? JSON.parse(text) : undefined;
    } catch {
      isJson = false;
    }

    if (!response.ok) {
      const problem = parsed as { detail?: string; title?: string } | undefined;
      throw new SandboxError(
        problem?.detail ||
          problem?.title ||
          STATUS_MESSAGES[response.status] ||
          `API request failed (${response.status}).`,
      );
    }
    if (!isJson) {
      throw new SandboxError(
        `The API returned a non-JSON ${response.status} response; a proxy may be intercepting the request.`,
      );
    }
    return parsed as T | undefined;
  };
}

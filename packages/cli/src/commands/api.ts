import { authCommands } from "@/commands/auth/shared.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, positional, type Spec } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { ApiError, UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";
import { VERSION } from "@/core/version.ts";
import { nativeLeaf } from "@/root/native.ts";

const BASE_URL = "https://api.bunny.net";

const COMMAND = "api <method> [path]";
const DESCRIPTION = "Make a raw API request to bunny.net.";

const VALID_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

// A non-JSON error body is usually an HTML error page, so keep the hint to one readable line.
function previewBody(text: string): string | undefined {
  if (!text) return undefined;
  if (/<!doctype html|<html[\s>]/i.test(text)) {
    return "The API returned an HTML page instead of JSON. Check the path.";
  }
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 300)}...` : line;
}

interface ApiArgs {
  method: string;
  path?: string;
  body?: string;
  /** The `--output` the person asked for; the command writes its own output, so the runner always sees text. */
  format: OutputFormat;
}

/**
 * Make a raw authenticated HTTP request to the bunny.net API.
 *
 * A convenient low-level way to call any bunny.net API endpoint.
 * Auth is handled automatically via your configured API key.
 *
 * @example
 * ```bash
 * # List pull zones
 * bunny api GET /pullzone
 *
 * # List databases
 * bunny api GET /database/v2/databases
 *
 * # Create a database
 * bunny api POST /database/v2/databases --body '{"name":"test","storage_region":"DE","primary_regions":["DE"]}'
 *
 * # Delete a resource
 * bunny api DELETE /dnszone/12345
 *
 * # Pipe body from stdin
 * echo '{"name":"test"}' | bunny api POST /database/v2/databases
 * ```
 */
const command = authCommands.nativeFlow<ApiArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 api GET /pullzone", "List pull zones"],
    ["$0 api GET /database/v2/databases", "List databases"],
    [
      '$0 api POST /database/v2/databases --body \'{"name":"test"}\'',
      "Create with JSON body",
    ],
  ],
  run: (args) => fromLegacy(() => request(args)),
  json: () => undefined,
  exitCode: (code) => code,
  errors: {},
});

/** `bunny api` as a leaf: it writes its own output, so the runner is told text and the command reads `format`. */
export const apiLeaf = nativeLeaf(
  {
    command: command.command,
    describe: command.describe,
    examples: command.examples,
    positionals: {
      method: {
        ...positional.string(
          "method",
          "HTTP method (GET, POST, PUT, PATCH, DELETE)",
        ),
        required: true,
      } as Spec<string>,
      path: positional.string("path", "API endpoint path (e.g. /pullzone)"),
    },
    flags: { body: flag.string("body", "JSON request body", { alias: "b" }) },
  },
  (values, globals) =>
    command.run({
      ...globals,
      ...values,
      output: "text",
      format: globals.output,
    }),
);

async function request({
  method: rawMethod,
  path,
  body: bodyFlag,
  profile,
  format: output,
  verbose,
  apiKey,
}: ApiArgs & GlobalArgs): Promise<0 | 1> {
  const method = rawMethod.toUpperCase();
  if (!VALID_METHODS.includes(method as any)) {
    throw new UserError(
      `Invalid method: ${rawMethod}`,
      `Use one of: ${VALID_METHODS.join(", ")}`,
    );
  }

  if (!path) {
    throw new UserError(
      "Path is required.",
      "Example: bunny api GET /pullzone",
    );
  }

  const config = resolveConfig(profile, apiKey, verbose);
  if (!config.apiKey) {
    throw new UserError("Not logged in.", 'Run "bunny login" to authenticate.');
  }

  const baseUrl = config.apiUrl ?? BASE_URL;
  const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;

  // Body: --body flag, or read from stdin if not a TTY
  let requestBody: string | undefined = bodyFlag;
  if (!requestBody && !process.stdin.isTTY && method !== "GET") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    const stdin = Buffer.concat(chunks).toString("utf-8").trim();
    if (stdin) requestBody = stdin;
  }

  if (requestBody) {
    // Validate JSON
    try {
      JSON.parse(requestBody);
    } catch {
      throw new UserError(
        "Invalid JSON body.",
        "Ensure --body contains valid JSON.",
      );
    }
  }

  const headers: Record<string, string> = {
    AccessKey: config.apiKey,
    "User-Agent": `bunny-cli/${VERSION}`,
    Accept: "application/json",
  };

  if (requestBody) {
    headers["Content-Type"] = "application/json";
  }

  if (verbose) {
    logger.debug(`→ ${method} ${url}`, true);
    if (requestBody) logger.debug(`→ Body: ${requestBody}`, true);
  }

  const res = await fetch(url, {
    method,
    headers,
    body: requestBody,
  });

  if (verbose) {
    logger.debug(`← ${res.status} ${res.statusText}`, true);
  }

  // Route through ApiError so the shared 401 guidance applies here too.
  if (res.status === 401) throw new ApiError("Unauthorized.", 401);

  const text = await res.text();

  // Try to parse and pretty-print JSON
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON — output raw
    if (!res.ok) {
      const error = new ApiError(
        `${res.status} ${res.statusText}`.trim(),
        res.status,
      );
      error.hint = previewBody(text);
      throw error;
    }
    if (text) await writeStdout(`${text}\n`);
    return 0;
  }

  if (!res.ok) {
    if (output === "json") {
      await writeStdout(
        `${JSON.stringify({ error: parsed, status: res.status }, null, 2)}\n`,
      );
    } else {
      const msg =
        typeof parsed === "object" && parsed !== null
          ? ((parsed as any).detail ??
            (parsed as any).Message ??
            (parsed as any).title ??
            `${res.status} ${res.statusText}`)
          : `${res.status} ${res.statusText}`;
      throw new UserError(msg);
    }
    return 1;
  }

  await writeStdout(`${JSON.stringify(parsed, null, 2)}\n`);
  return 0;
}

/**
 * Await the write callback so large payloads piped to another process aren't
 * truncated — console.log to a POSIX pipe is async (with no way to wait for
 * it), and the runtime can exit before the buffer drains.
 */
function writeStdout(data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(data, (err) => (err ? reject(err) : resolve()));
  });
}

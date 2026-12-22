import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  type AdapterClient,
  createExecutor,
  introspect,
} from "@bunny.net/database-adapter";
import { createRestHandler, requireAuth } from "@bunny.net/database-rest";
import { readAsset } from "./assets.ts";

export interface StudioOptions {
  client: AdapterClient;
  /** 0 picks a free port. */
  port?: number;
  /** Errors stay in the terminal: the browser only gets a generic message. */
  onError?: (message: string) => void;
}

export interface RunningStudio {
  /** The studio's address, with the one-off session token the page signs in with. */
  url: string;
  port: number;
  sessionToken: string;
  close: () => Promise<void>;
}

// Hostnames that are safe to accept on a loopback-bound server. Requests with
// any other Host header are rejected to defend against DNS-rebinding attacks
// where a browser resolves an attacker-controlled name to 127.0.0.1.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isAllowedHost = (hostHeader: string | null): boolean => {
  if (!hostHeader) return false;
  // Strip an optional :port suffix. IPv6 hosts in Host headers are bracketed
  // (e.g. "[::1]:4488") so the trailing :port is unambiguous.
  const hostOnly = hostHeader.replace(/:\d+$/, "");
  return LOOPBACK_HOSTS.has(hostOnly);
};

const AUTH_COOKIE = "bunny_studio_auth";

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
};

const handleAuth = async (
  req: Request,
  sessionToken: string,
): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ message: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const provided = (body as { token?: unknown })?.token;
  if (typeof provided !== "string" || !safeEqual(provided, sessionToken)) {
    return new Response(JSON.stringify({ message: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": `${AUTH_COOKIE}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`,
    },
  });
};

const describe = (err: unknown) =>
  `API error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`;

/** Studio requests are small JSON documents, so anything bigger is refused. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

const BLOB_PREVIEW_BYTES = 64;

/** A blob as SQL writes it, cut short: JSON has no bytes. */
const readable = (value: unknown) => {
  if (!(value instanceof Uint8Array)) return value;
  const hex = Buffer.from(value.subarray(0, BLOB_PREVIEW_BYTES))
    .toString("hex")
    .toUpperCase();
  return value.length > BLOB_PREVIEW_BYTES
    ? `X'${hex}…' (${value.length} bytes)`
    : `X'${hex}'`;
};

const toRequest = async (
  req: IncomingMessage,
  url: URL,
): Promise<Request | undefined> => {
  const method = req.method ?? "GET";
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, String(value));
  }
  if (method === "GET" || method === "HEAD") {
    return new Request(url.href, { method, headers });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return new Request(url.href, {
    method,
    headers,
    body: size > 0 ? Buffer.concat(chunks) : undefined,
  });
};

const send = async (res: ServerResponse, response: Response) => {
  const body = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(body);
};

/**
 * Serve the studio on 127.0.0.1 until `close`. Opening a browser, printing the
 * URL and stopping on Ctrl+C are the host's.
 */
export async function startStudio(
  options: StudioOptions,
): Promise<RunningStudio> {
  const { client, port = 4488, onError = console.error } = options;

  const schema = await introspect({ client });
  const { execute } = createExecutor({ client });
  const executor: ReturnType<typeof createExecutor> = {
    execute: async (sql, args) => {
      const { columns, rows } = await execute(sql, args);
      return {
        columns,
        rows: rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]) => [name, readable(value)]),
          ),
        ),
      };
    },
  };
  // Random per-startup token. The browser URL carries it once as ?token=…;
  // the client posts it to /api/auth which then sets an HttpOnly cookie that
  // gates every subsequent /api/* request.
  const sessionToken = randomBytes(32).toString("hex");
  const handleRest = requireAuth(
    createRestHandler(executor, schema, {
      basePath: "/api",
      onError: (err) => onError(describe(err)),
    }),
    { token: sessionToken, cookieName: AUTH_COOKIE },
  );

  const respond = async (req: IncomingMessage): Promise<Response> => {
    // Reject requests whose Host header isn't a loopback hostname, to protect
    // against DNS rebinding.
    if (!isAllowedHost(req.headers.host ?? null)) {
      return new Response("Forbidden", { status: 403 });
    }
    const url = URL.parse(req.url ?? "/", "http://localhost");
    if (!url) return new Response("Bad Request", { status: 400 });

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const request = await toRequest(req, url);
      if (!request) return new Response("Payload Too Large", { status: 413 });
      // The handshake endpoint: public, but it only succeeds with the session token.
      if (url.pathname === "/api/auth") {
        return await handleAuth(request, sessionToken);
      }
      return await handleRest(request);
    }

    // Any other path is the app's own route.
    const asset =
      (await readAsset(url.pathname)) ?? (await readAsset("/index.html"));
    if (!asset) return new Response("Not Found", { status: 404 });
    return new Response(new Uint8Array(asset.body), {
      headers: { "Content-Type": asset.type },
    });
  };

  // Read before listening, so a client that was never built fails here and not in the browser.
  await readAsset("/index.html");

  const server = createServer((req, res) => {
    respond(req)
      .catch((err: unknown) => {
        onError(describe(err));
        return Response.json({ message: "Internal error" }, { status: 500 });
      })
      .then((response) => send(res, response))
      .catch(() => res.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: Error & { code?: string }) => {
      reject(
        err.code === "EADDRINUSE"
          ? new Error(
              `Port ${port} is already in use. Try a different port with --port <number>.`,
            )
          : err,
      );
    });
    server.listen(port, "127.0.0.1", resolve);
  });

  const bound = (server.address() as AddressInfo).port;
  return {
    url: `http://localhost:${bound}/?token=${sessionToken}`,
    port: bound,
    sessionToken,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

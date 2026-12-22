/**
 * The bunny MCP server as a bunny.net Edge Script.
 *
 * Same tools, same catalogue, same shaping as the stdio server (`bunny mcp`). The
 * differences are all about the host:
 *
 * - Request-scoped. Each POST runs its own MCP server and finishes with the
 *   response. Nothing lives between requests, so any isolate in any PoP can
 *   answer any request.
 * - Sessionless. Only MCP 2026-07-28, the protocol revision without
 *   `Mcp-Session-Id`. Sessions held in one isolate's memory would 404 the
 *   moment a client's next request lands somewhere else.
 * - No secret. Every request brings its own `AccessKey` (or
 *   `Authorization: Bearer`) header, exactly as with the container build.
 *
 * Build:  pnpm build:edge       (bundles to apps/mcp-edge/dist/edge.js)
 * Local:  deno run -A apps/mcp-edge/dist/edge.js
 * Deploy: bunny scripts deploy apps/mcp-edge/dist/edge.js
 *
 * Connections can still narrow themselves: /mcp?groups=dns&readOnly=1
 */
import * as BunnySDK from "@bunny.net/edgescript-sdk";
import { httpLayer, MODES, type Mode, splitList } from "@bunny.net/mcp";
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

/** The ceiling for every connection, set per script in Env Configuration. */
const env = (name: string) => globalThis.Deno?.env.get(name);
const mode: Mode = MODES.find((m) => m === env("MCP_MODE")) ?? "agent";

const routes = httpLayer(
  {
    transport: "http",
    mode,
    groups: splitList(env("MCP_GROUPS") ?? ""),
    readOnly: env("MCP_READ_ONLY") === "1",
    secretFields: env("MCP_SECRET_FIELDS") === "1",
  },
  { stateless: true },
);

// Built once per isolate at module scope, reused by every request it serves.
const app = HttpRouter.toWebHandler(routes.pipe(Layer.provide(HttpServer.layerServices)), { disableLogger: true });

BunnySDK.net.http.serve((request: Request) => app.handler(request));

declare global {
  // Edge Scripting runs on Deno; declared here so the file type-checks under Node types.
  var Deno: { env: { get(name: string): string | undefined } } | undefined;
}

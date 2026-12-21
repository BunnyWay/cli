/**
 * The MCP server, ready for a host to give it a transport. Hosts only pick
 * stdio or HTTP and provide the platform: `bunny mcp` uses Node, the Edge
 * Script uses Web-standard Request/Response.
 */
import { Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { type Options, SERVER, toolSource } from "./tools.ts";

/** Every revision a long-lived server can speak, newest first. */
const ALL_PROTOCOLS = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;

/** MCP over stdio, for local agents. Needs a `Stdio` service from the host. */
export const stdioLayer = (options: Options) =>
  McpServer.layerStdio({
    ...SERVER,
    protocols: ALL_PROTOCOLS,
    registrations: toolSource(options),
    onStdinEnd: "interrupt",
  });

export interface HttpOptions {
  /**
   * Request-scoped and sessionless: each request runs its own server, so any
   * isolate can answer it. Only MCP 2026-07-28 works without sessions.
   * Otherwise the server is long-lived, keeps sessions and speaks every revision.
   */
  readonly stateless?: boolean;
}

/** MCP at `/mcp` plus `/health`, as routes. The host serves them. */
export const httpLayer = (options: Options, { stateless = false }: HttpOptions = {}) => {
  const config = { ...SERVER, path: "/mcp" as const, registrations: toolSource(options) };
  const mcp = stateless
    ? McpServer.layerHttpRequestScoped({ ...config, protocols: [McpProtocol.v2026_07_28] })
    : McpServer.layerHttp({ ...config, protocols: ALL_PROTOCOLS });
  const health = HttpRouter.add("GET", "/health", HttpServerResponse.json({ ok: true, mode: options.mode }));

  return Layer.mergeAll(mcp, health);
};

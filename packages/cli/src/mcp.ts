/**
 * The MCP interface: a second front end over the same catalogue and the same
 * `execute` the CLI uses. It controls what reaches the agent's context:
 *
 * - In: a handful of hand-picked tools with slim schemas and the
 *   business-object actions, plus bunny_search / bunny_describe / bunny_run
 *   for every other command and action.
 * - Out: every result is shaped (default fields, secrets dropped, empties
 *   stripped, lists capped) before the agent sees it. See shape.ts.
 *
 *   bunny mcp                          # stdio, key from --api-key, BUNNYNET_API_KEY or --profile
 *   bunny mcp --http --port 8787       # Streamable HTTP at /mcp on 127.0.0.1 (or --host), key per request
 *   bunny mcp --mode all               # one tool per command and action, for comparison
 *
 * The HTTP server is long-lived and keeps sessions, so it serves the 2025
 * protocol revisions most clients speak today as well as 2026-07-28. The
 * Edge Script in apps/mcp-edge is the stateless alternative over the same tools.
 *
 * Over stdio the server runs on the person's own machine, so it also offers
 * `vault`: the connections they saved with `bunny stream import connect`,
 * which a tool names (`vimeo:work`) and never returns. HTTP doesn't: it
 * can serve other machines, as the Edge Script does.
 */
import { createServer } from "node:http";
import { Catalogue } from "@bunny.net/catalogue";
import { httpLayer, MODES, type Options, splitList, stdioLayer } from "@bunny.net/mcp";
import { NodeHttpServer, NodeStdio } from "@effect/platform-node";
import { Config, type Context, Effect, type FileSystem, Layer, Option, type Path } from "effect";
import { Command, Flag } from "effect/cli";
import { HttpRouter } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { requestTimeout } from "./api.ts";
import { resolveCredential } from "./credentials.ts";
import { processLive } from "./local.ts";
import { vaultLive } from "./vault.ts";

/** This machine's vault, over the run's own programs and files: what the stdio server adds to every server's ports. */
const localVault = (
  services: Context.Context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path>,
) => vaultLive.pipe(Layer.provide(processLive), Layer.provide(Layer.succeedContext(services)));

export const serve = (options: Options & { readonly host: string; readonly port: number }) =>
  Layer.launch(
    options.transport === "stdio"
      ? stdioLayer(options).pipe(Layer.provide(NodeStdio.layer))
      : HttpRouter.serve(httpLayer(options)).pipe(
          Layer.provide(NodeHttpServer.layer(createServer, { port: options.port, host: options.host })),
        ),
  );

export const mcpCommand = Command.make(
  "mcp",
  {
    http: Flag.Boolean("http").pipe(
      Flag.withDescription("Serve Streamable HTTP at /mcp instead of stdio"),
      Flag.withDefault(false),
    ),
    host: Flag.String("host").pipe(
      Flag.withDescription("Address --http listens on: 0.0.0.0 for every IPv4 interface"),
      Flag.withDefault("127.0.0.1"),
    ),
    port: Flag.Int("port").pipe(Flag.withFallbackConfig(Config.Port("PORT")), Flag.withDefault(8787)),
    mode: Flag.Literals("mode", MODES).pipe(
      Flag.withDescription(
        "agent: hand-picked tools + search (default). search: only bunny_search / bunny_describe / bunny_run. all: one tool per command.",
      ),
      Flag.withDefault("agent"),
    ),
    groups: Flag.String("groups").pipe(
      Flag.withDescription(
        `Only expose these groups (comma separated): ${Catalogue.groups.map((g) => g.name).join(", ")}`,
      ),
      Flag.optional,
    ),
    readOnly: Flag.Boolean("read-only").pipe(
      Flag.withDescription("Only expose commands and actions that read"),
      Flag.withDefault(false),
    ),
    secretFields: Flag.Boolean("secret-fields").pipe(
      Flag.withDescription("Let tools return secret fields (passwords, keys) when a call asks for them"),
      Flag.withDefault(false),
    ),
  },
  ({ http, host, port, mode, groups, readOnly, secretFields }) =>
    Effect.gen(function* () {
      // Over stdio the server acts for one account: the same key the CLI would use.
      // Not found yet is fine; each tool call then explains what to set.
      const credential = http ? undefined : yield* Effect.option(resolveCredential());
      const services = yield* Effect.context<
        ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
      >();

      return yield* serve({
        transport: http ? "http" : "stdio",
        host,
        port,
        mode,
        readOnly,
        secretFields,
        groups: Option.match(groups, { onNone: () => [], onSome: splitList }),
        timeout: yield* requestTimeout,
        ...(credential && Option.isSome(credential) ? { credential: credential.value } : {}),
        // Only over stdio, on the person's machine: a server reachable from elsewhere never reads their connections.
        ...(http ? {} : { local: { vault: localVault(services) } }),
      });
    }),
).pipe(
  Command.withDescription(
    "Run the MCP server over stdio, or Streamable HTTP with --http. The Edge Script in apps/mcp-edge is the stateless remote alternative.",
  ),
);

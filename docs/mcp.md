# The MCP server

The same commands and business-object actions the CLI has, served as MCP tools. One package (`@bunny.net/mcp`) holds the tools; three hosts serve them: `bunny mcp` over stdio, `bunny mcp --http` on Node, and an Edge Script.

## Running it

```sh
pnpm bunny mcp                                  # stdio, agent mode (default)
pnpm bunny mcp --mode search                    # only bunny_search / bunny_describe / bunny_run
pnpm bunny mcp --mode all                       # one tool per command, for comparison
pnpm bunny mcp --groups dns,pullzones --read-only
pnpm mcp:smoke [--mode agent|search|all] [--bin packages/cli/dist/binaries/bun-darwin-arm64/bunny]
```

| Mode              | Tools                                                                                          | `tools/list` size |
| ----------------- | ---------------------------------------------------------------------------------------------- | ----------------- |
| `agent` (default) | The overlay's `agentTools`, every business-object action but settings groups', the search trio | ~22 KB            |
| `search`          | `bunny_search`, `bunny_describe`, `bunny_run`                                                  | ~1.6 KB           |
| `all`             | Every command and action                                                                       | ~365 KB           |

`pnpm mcp:smoke` prints the current size. In every mode the search trio (where listed) finds, describes and runs business-object actions as well as generated commands, from the same list the CLI mounts (`discovery` in `@bunny.net/domain`): an action that replaces a generated command (`storage zones create`) stands in for it there too. Actions that need this machine (local files, programs, git, a browser or the working directory: `sites deploy`, `storage files upload` and `download`, `scripts deploy`, `scripts init`, `scripts env pull` and `push`) are CLI only, never a tool, and so are `bunny api`, `open` and `docs`. Tools that delete or invalidate something carry `destructiveHint`.

**Imports from other video platforms, without their keys reaching the agent.** Save a provider's credentials once, on your machine: `bunny stream import connect vimeo --name work` (asked without echo, or read from `VIMEO_ACCESS_TOKEN`), stored in the OS keychain (macOS Keychain, or the Secret Service through `secret-tool` on Linux) or, failing that, `~/.config/bunny/connections.json` readable by you only. Over stdio, `bunny mcp` then offers `bunny_stream_import_preview` (what's there per folder, sizes and lengths, what the library holds already, the transcription estimate), `bunny_stream_import_start` and `bunny_stream_import_connections_list` / `_remove`, which take `connection: "vimeo:work"` and nothing secret; results never hold a credential or a signed URL. `connect` itself stays CLI only. A remote server (`bunny mcp --http`, the Edge Script) has no access to your connections and offers none of these. In a script, `--connection vimeo` takes the credentials from flags or env for that run without saving them.

Add it to Claude Code:

```sh
claude mcp add bunny -e BUNNYNET_API_KEY=$BUNNYNET_API_KEY -- node /path/to/cli-mcp/packages/cli/src/bin.ts mcp
```

### Remote, over Node HTTP

```sh
pnpm mcp:http                         # Streamable HTTP at /mcp, health at /health (PORT or --port, default 8787)
```

It listens on 127.0.0.1. `--host` sets another address: `bunny mcp --http --host 0.0.0.0` serves other machines (in a container, for instance).

A long-lived server, for local testing or self-hosting. It holds no key: each request sends its own `AccessKey` header, and a connection can narrow itself with `?groups=`, `?readOnly=1` or `?mode=`. Because it's long-lived it keeps sessions, so it also serves clients on the 2025 MCP revisions.

### Remote, on Edge Scripting

`apps/mcp-edge/script.ts` serves the same tools from a bunny.net Edge Script. It speaks MCP 2026-07-28, the stateless revision: every request carries its own protocol version and client info, so any isolate in any PoP can answer it. Clients that only speak the 2025 revisions can't connect.

```sh
pnpm build:edge                       # bundles to apps/mcp-edge/dist/edge.js (~1.5 MB, SDK external)
```

Upload the bundle as an Edge Script (with the current CLI, or the dashboard). The script holds no key either: each request sends `AccessKey: <key>` (or `Authorization: Bearer <key>`), so one deployment serves every account. `MCP_MODE`, `MCP_GROUPS`, `MCP_READ_ONLY` and `MCP_SECRET_FIELDS` env vars set the ceiling for a deployment, and a connection can narrow it with query parameters, never widen it:

```
https://<script-url>/mcp?groups=dns&readOnly=1   # DNS read tools + search; writes unreachable even through bunny_run
https://<script-url>/mcp?mode=search
```

To run the bundle locally, map `@bunny.net/edgescript-sdk` to `npm:@bunny.net/edgescript-sdk@0.13.0` in a `deno.json` and run `deno run -A --config deno.json apps/mcp-edge/dist/edge.js`.

## Controlling context

The MCP server decides what reaches the agent in both directions. All of it is configured in the overlay (`generator/overlay/`, one file per product) and checked by the generator: a field name that does not exist in the spec fails generation.

**Tool definitions (in)**

- `agentTools`: the commands loaded up front, with short agent-facing descriptions. Pull zones (list, get, purge), purge URL, DNS (list zones, list/add/delete records), storage zones (list). Everything else is reachable through `bunny_search` → `bunny_describe` → `bunny_run`.
- `bodyFields`: a request body with more than 20 properties lists the fields shown up front, and the generator fails without the list. Agents see the required ones plus these, and the CLI makes only these flags (`pullzones update` has 9 body flags, not 139). Pull zone update's schema goes from 21.8 KB to 1.2 KB; `bunny_describe` with `full: true` returns the rest, and settings groups (`bunny_pullzones_caching_set`) change the rest a group at a time.

**Results (out)**, in `packages/catalogue/src/shape.ts`, for every call:

1. `views`: default fields per response model, like `kubectl get` columns. A pull zone returns 12 of its 171 fields. Agents pass `fields` for others, or `full: true`.
2. `secretFields`: storage passwords, API keys, signing keys and certificate keys are dropped, even when a call names them or passes `full: true`. A server started with `bunny mcp --secret-fields` (on Edge, `MCP_SECRET_FIELDS=1`) returns the ones a call asks for either way; a connection can't turn that on.
3. Nulls, empty strings and empty arrays are stripped. `false` and `0` stay.
4. Lists are capped at 25 items for agents, with `TotalItems` and a note on how to get more.

On synthetic data built from the spec's own models, 25 pull zones go from 155 KB raw to 7.5 KB shaped (a test checks it stays under a tenth).

The CLI uses the same views and stripping, without the cap or the secret filter.

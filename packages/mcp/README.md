# @bunny.net/mcp

The MCP tools, with no transport and no Node: generated commands and business-object actions as tools, the `bunny_search` / `bunny_describe` / `bunny_run` trio, and the `agent`, `search` and `all` modes. Hosts pick a transport and provide credentials:

```mermaid
flowchart LR
  tools["@bunny.net/mcp<br/>tools.ts, server.ts"] --> stdio["bunny mcp<br/>stdio"]
  tools --> http["bunny mcp --http<br/>Node, sessions"]
  tools --> edge["apps/mcp-edge<br/>Edge Script, stateless"]
```

Commands and actions come from `@bunny.net/domain`'s `discovery`, the same list the CLI mounts. A host can pass `ports` (the `Api`, `Files` and local ports) instead of the live clients, and `local: { vault }` to offer the connections saved on its machine (only `bunny mcp` over stdio does); `tools.test.ts` runs every tool that way over `apiInMemory`, `localUnavailable` and `probeInMemory`.

An action is a tool only if MCP can provide everything it needs from the machine (the IR's `needs`): probing a public URL, nothing else. An action that reads or writes local files (`storage files upload` and `download`), runs programs, uses git, changes the working directory or opens a browser (`sites deploy`, `scripts deploy`, `scripts init`, `scripts env pull|push`) isn't one; those ports are provided as unavailable. The CLI's `bunny api` isn't a tool either: a raw request would skip tool groups, hidden operations and secret shaping. See "Local effects" in [docs/architecture.md](../../docs/architecture.md#local-effects).

Results go through the catalogue's `shape`, so agents see the same default fields as `bunny ... list`, with secrets withheld and lists capped. See [docs/mcp.md](../../docs/mcp.md).

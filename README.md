<div align="center">
  <a href="https://bunny.net">
    <img src="https://raw.githubusercontent.com/BunnyWay/.github/main/profile/assets/cover.png" alt="bunny.net" width="100%" />
  </a>

  <p>
    <a href="https://bunny.net/docs/cli">Docs</a> ·
    <a href="https://bunny.net/docs/api-reference">API Reference</a> ·
    <a href="https://github.com/BunnyWay/cli/blob/main/packages/cli/CHANGELOG.md">Changelog</a> ·
    <a href="https://discord.gg/bunnynet">Discord</a> ·
    <a href="https://github.com/BunnyWay/cli/issues">Issues</a> ·
    <a href="mailto:support@bunny.net">Support</a>
  </p>
</div>

# bunny.net CLI

The `bunny` command line for [bunny.net](https://bunny.net), an MCP server for agents, and the standalone libraries they're built beside. Most of the CLI is generated. One generator reads the OpenAPI specs plus a small hand-written overlay, and from that you get:

- **the `bunny` CLI**: every operation in the core, Edge Scripting, Database, Stream and Magic Containers APIs as a command, plus higher-level commands for things people actually manage (a site, a storage zone and the pull zone serving it, an Edge Script and its secrets);
- **an MCP server** over all of it, for agents, over stdio, HTTP or an Edge Script;
- **`bunny deploy`**, which makes an account match a `bunny.jsonc` file;
- **the [reference docs](docs/reference/README.md)** for every command.

```mermaid
flowchart LR
  specs["OpenAPI specs<br/>specs/*.json"] --> gen["generator"]
  overlay["overlay<br/>one file per product"] --> gen
  gen --> ir[("IR<br/>one versioned document")]
  ir --> cli["bunny CLI"]
  ir --> mcp["MCP server"]
  ir --> deploy["bunny deploy"]
  ir --> docs["docs/reference"]
```

## Install

```sh
# A standalone binary: macOS, Linux (glibc and musl), no Node needed
curl -fsSL https://cli.bunny.net/install.sh | sh

# Or from npm, on Node 22 or later
npm install -g @bunny.net/cli
```

Windows binaries are on each [GitHub release](https://github.com/BunnyWay/cli/releases).

Coming from 0.x? Run `bunny migrate` in a project to move its `.bunny/` links and old `bunny.jsonc` into the new format. Your login (`~/.config/bunnynet.json`) carries over as it is. `bunny migrate` also offers to save the import credentials 0.x kept (Vimeo, S3 and the rest) as connections.

## Use it

```sh
bunny login                          # opens the browser; or --api-key <key>, or export BUNNYNET_API_KEY
bunny whoami

bunny --help
bunny dns zones list --per-page 5
bunny dns records add example.com --type cname --name www --value my.b-cdn.net --dry-run
bunny pullzones get my-zone          # by name or id
bunny sites deploy --build           # detect the framework, build, upload, publish
bunny search purge cache             # find a command by what you want to do
```

Anything that changes your account asks first and takes `--dry-run`, which reads but never writes. [docs/cli.md](docs/cli.md) has a longer tour and how every command behaves.

### Deploy a project

[`examples/deploy`](examples/deploy/bunny.jsonc) declares a storage zone, a pull zone serving it, an Edge Script with variables and secrets, a database, and a staging environment:

```sh
cp examples/deploy/.env.example examples/deploy/.env
bunny deploy --config examples/deploy/bunny.jsonc --dry-run   # the plan, and every request it would send
```

The other [examples](examples) cover static assets, containers and Edge Script assets, each with its own README.

### Use it from an agent

```sh
claude mcp add bunny -e BUNNYNET_API_KEY=$BUNNYNET_API_KEY -- bunny mcp
```

[docs/mcp.md](docs/mcp.md) covers the modes, the remote servers and how results are kept small for agents.

## How it works

Three ideas carry most of the design:

1. **Commands are generated, not written.** A new API endpoint needs nothing but `pnpm generate`. The overlay (`generator/overlay/<product>.ts`, one file per product team) only says what the spec can't: names, default columns, prompts, secrets.
2. **Business objects sit on top.** Things that span several API calls (a site is a storage zone, a pull zone, edge rules and a state file) are declared as data in the overlay, with their behaviour in `packages/domain`. They become commands, MCP tools and `bunny.jsonc` sections at once.
3. **One IR in the middle.** The generator writes a single versioned document (the IR). The CLI, the MCP server, deploy and the docs read only that, never the specs.

The code is a stack of packages where dependencies only point down, and only the CLI touches Node, so everything below it also runs on Edge Scripting:

```mermaid
flowchart TD
  cli["@bunny.net/cli<br/>the bunny binary"] --> config["@bunny.net/config<br/>bunny.jsonc"]
  cli --> mcp["@bunny.net/mcp<br/>tools, transport-free"]
  edge["apps/mcp-edge"] --> mcp
  config --> domain["@bunny.net/domain<br/>business objects, deploy engine"]
  mcp --> domain
  domain --> catalogue["@bunny.net/catalogue<br/>generated commands, the Api port"]
  catalogue --> ir["@bunny.net/ir<br/>the IR and its Schema"]
```

[docs/architecture.md](docs/architecture.md) has the full design and the decisions behind it.

## Packages

| Package                                                            | Name                              | What it is                                                                              |
| ------------------------------------------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------- |
| [`packages/cli/`](packages/cli/)                                   | `@bunny.net/cli`                  | The `bunny` CLI. Published; the packages below it are part of it and aren't             |
| [`packages/mcp/`](packages/mcp/)                                   | `@bunny.net/mcp`                  | The MCP tools, with no transport                                                        |
| [`packages/config/`](packages/config/)                             | `@bunny.net/config`               | `bunny.jsonc`: parsing, environments, references                                        |
| [`packages/domain/`](packages/domain/)                             | `@bunny.net/domain`               | Business objects, the deploy engine, the ports to this machine                          |
| [`packages/catalogue/`](packages/catalogue/)                       | `@bunny.net/catalogue`            | Every API operation as a command                                                        |
| [`packages/ir/`](packages/ir/)                                     | `@bunny.net/ir`                   | The IR and its Schema                                                                   |
| [`packages/openapi-client/`](packages/openapi-client/)             | `@bunny.net/openapi-client`       | Standalone, type-safe OpenAPI client for bunny.net                                      |
| [`packages/sandbox/`](packages/sandbox/)                           | `@bunny.net/sandbox`              | Standalone sandbox SDK over Magic Containers and SSH                                    |
| [`packages/stream-import/`](packages/stream-import/)               | `@bunny.net/stream-import`        | Headless engine for importing video libraries into Stream                               |
| `packages/stream-import-<source>/`                                 | `@bunny.net/stream-import-<src>`  | Stream import source adapters: vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove |
| [`packages/database-client/`](packages/database-client/)           | `@bunny.net/database-client`      | Standalone `fetch`-only SQL client for server-side code (Edge Scripting, Bun, Node)     |
| [`packages/database-shell/`](packages/database-shell/)             | `@bunny.net/database-shell`       | Standalone interactive SQL shell for Bunny Database (`bsql`)                            |
| [`packages/database-openapi/`](packages/database-openapi/)         | `@bunny.net/database-openapi`     | Generate OpenAPI 3.0 specs from a database schema                                       |
| [`packages/database-rest/`](packages/database-rest/)               | `@bunny.net/database-rest`        | PostgREST-like REST API handler (database-agnostic)                                     |
| [`packages/database-adapter/`](packages/database-adapter/)         | `@bunny.net/database-adapter`     | Bunny Database adapter for database-rest                                                |
| [`packages/framework-detector/`](packages/framework-detector/)     | `@bunny.net/framework-detector`   | Detects a project's framework from its files                                            |
| [`packages/scriptable-dns-types/`](packages/scriptable-dns-types/) | `@bunny.net/scriptable-dns-types` | Ambient TypeScript types for the Scriptable DNS runtime                                 |

The first six are the CLI. The rest are standalone libraries, each published on its own; [docs/libraries.md](docs/libraries.md) explains how they build and publish.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md): setup, a map of the repo, and which kind of change you're making. Everything else is indexed in [docs/](docs/README.md).

```sh
pnpm install
pnpm bunny --help        # the CLI from this checkout, no build step
pnpm check               # the CLI: types, lint, tests, spec lint
pnpm check:libs          # the libraries: types and tests (needs Bun)
```

## License

[MIT](./LICENSE)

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

# @bunny.net/monorepo

Monorepo for the [bunny.net](https://bunny.net) CLI and supporting packages.

## Packages

| Package                                                            | Name                              | Description                                                                             |
| ------------------------------------------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------- |
| [`packages/cli/`](packages/cli/)                                   | `@bunny.net/cli`                  | Command-line interface for bunny.net                                                    |
| [`packages/openapi-client/`](packages/openapi-client/)             | `@bunny.net/openapi-client`       | Standalone, type-safe OpenAPI client for bunny.net                                      |
| [`packages/sandbox/`](packages/sandbox/)                           | `@bunny.net/sandbox`              | Standalone sandbox SDK over Magic Containers and SSH                                    |
| [`packages/stream-import/`](packages/stream-import/)               | `@bunny.net/stream-import`        | Headless engine for importing video libraries into Stream                               |
| `packages/stream-import-<source>/`                                 | `@bunny.net/stream-import-<src>`  | Stream import source adapters: vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove |
| [`packages/config/`](packages/config/)                             | `@bunny.net/config`               | Shared Zod schemas, types, and JSON Schema for `bunny.jsonc` (app + sites)              |
| [`packages/database-client/`](packages/database-client/)           | `@bunny.net/database-client`      | Standalone `fetch`-only SQL client for server-side code (Edge Scripting, Bun, Node)     |
| [`packages/database-shell/`](packages/database-shell/)             | `@bunny.net/database-shell`       | Standalone interactive SQL shell for Bunny Database                                     |
| [`packages/database-openapi/`](packages/database-openapi/)         | `@bunny.net/database-openapi`     | Generate OpenAPI 3.0 specs from a database schema                                       |
| [`packages/database-rest/`](packages/database-rest/)               | `@bunny.net/database-rest`        | PostgREST-like REST API handler (database-agnostic)                                     |
| [`packages/database-adapter/`](packages/database-adapter/)         | `@bunny.net/database-adapter`     | Bunny Database adapter for database-rest                                                |
| [`packages/scriptable-dns-types/`](packages/scriptable-dns-types/) | `@bunny.net/scriptable-dns-types` | Ambient TypeScript types for the Scriptable DNS runtime                                 |

See each package's README for usage and API documentation. Commands and flags are documented in the [CLI README](packages/cli/README.md).

## Installation

```bash
# Shell installer (downloads prebuilt binary)
curl -fsSL https://cli.bunny.net/install.sh | sh

# Or via npm
npm install -g @bunny.net/cli

# Or via bun
bun install -g @bunny.net/cli
```

## Development

```bash
# Install dependencies
bun install

# Run the CLI locally
bun ny <command>

# Examples
bun ny login
bun ny db list
bun ny sites deploy ./dist
```

`bun ny` runs the CLI from source, so any `bunny <command>` works as `bun ny <command>`. See the [CLI README](packages/cli/README.md) for the full command reference, and [`examples/sites/`](examples/sites/) for ready-to-copy `bunny.jsonc` site configs.

### Available scripts

```bash
# Type check the entire monorepo
bun run typecheck

# Run tests
bun test

# Build standalone executable
bun run build

# Update OpenAPI specs and regenerate types
bun run openapi:update

# Regenerate types from existing specs
bun run openapi:generate
```

### Changesets

This monorepo uses [changesets](https://github.com/changesets/changesets) for versioning and changelogs.

```bash
# Add a changeset (interactive prompt)
bun run changeset

# Apply changesets and bump versions
bun run version

# Publish all packages
bun run release
```

### Making the CLI available globally

```bash
bun link
bunny <command>
```

## License

[MIT](./LICENSE)

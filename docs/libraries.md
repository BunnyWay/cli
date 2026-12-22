# The libraries

Besides the CLI, this repo holds the standalone bunny.net libraries that are published to npm on their own. They came from the v0.x CLI's repo and keep its tooling: they're tested with Vitest (`openapi-client` and `stream-import*` still with Bun), built with `tsc` (or a build script), and know nothing of the IR, Effect or the overlay. The CLI's architecture ([architecture.md](architecture.md)) doesn't apply to them.

The v1 CLI takes two of the published ones, `@bunny.net/database-client` and `@bunny.net/framework-detector`, from npm like any other dependency. It also serves `db studio` with `@bunny.net/database-studio`, straight from this workspace: that package and the ones it's made of (`database-rest`, `database-adapter`, `database-openapi`) aren't published, so the CLI's bundle is how they ship. Their sources run on Node as well as Bun because of it. `stream import` reads Vimeo with `@bunny.net/stream-import-vimeo` from this workspace too, so a fix to it reaches both. Its sandbox code makes the same choices as `@bunny.net/sandbox` (agent tokens, cleanup on a failed create), without importing it.

## Packages

| Package                           | Published | Purpose                                                                                      |
| --------------------------------- | --------- | -------------------------------------------------------------------------------------------- |
| `@bunny.net/openapi-client`       | yes       | Type-safe API client generated from OpenAPI specs.                                           |
| `@bunny.net/database-client`      | yes       | SQL client for Bunny Database. `fetch`-only hrana-over-HTTP. Zero deps.                      |
| `@bunny.net/database-shell`       | yes       | Standalone SQL shell engine (REPL, dot-commands, formatting, masking). Binary: `bsql`.       |
| `@bunny.net/sandbox`              | yes       | Sandbox SDK over Magic Containers provisioning plus an SSH/SFTP transport.                   |
| `@bunny.net/framework-detector`   | yes       | Detects a project's framework from a snapshot of its files. Pure: no disk or network.        |
| `@bunny.net/scriptable-dns-types` | yes       | Ambient declarations for the Scriptable DNS runtime globals. Types only.                     |
| `@bunny.net/stream-import`        | yes       | Headless Stream import engine: discovery, dedup, collection mapping, fetch, resumable state. |
| `@bunny.net/stream-import-<src>`  | yes       | One source adapter per package: vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove.    |
| `@bunny.net/database-rest`        | no        | Mountable REST surface over a database.                                                      |
| `@bunny.net/database-adapter`     | no        | Introspection and adapter layer shared by studio and REST.                                   |
| `@bunny.net/database-openapi`     | no        | OpenAPI description of the REST surface.                                                     |
| `@bunny.net/database-studio`      | no        | Local web UI for a database: a Node server and a React client. `bunny db studio` serves it.  |

`database-shell-<platform>` hold only a `package.json` plus a compiled `bsql`, published by CI. Each package's README is the reference for its public API.

## Working on them

Install with `pnpm install` at the root, like the rest of the repo, and have [Bun](https://bun.sh) installed (the version in `.tool-versions`).

```sh
pnpm check:libs         # regenerate openapi-client's types, type-check every library, run their tests
pnpm openapi:generate   # openapi-client's types, from its pinned specs (gitignored, so run this first)
pnpm openapi:update     # fetch the latest specs, then generate
pnpm typecheck:libs     # tsc over every library (tsconfig.libs-check.json)
pnpm test:libs          # Vitest (the libs project in vitest.config.ts), then bun test for openapi-client and stream-import
pnpm build:libs         # build openapi-client, stream-import and the adapters into dist/
pnpm lint:prettier      # their Markdown (Biome formats everything else)
```

`pnpm check` at the root covers only the CLI. CI runs both, as separate jobs (`.github/workflows/ci.yml`).

**In-repo tooling resolves the libraries from source.** Their `exports`/`main`/`types` point at `dist/`, but `tsconfig.libs.json` maps every `@bunny.net/<library>` to its `src/` through `paths`, and every library's `tsconfig.json` extends it. Vitest (`resolve.tsconfigPaths`), `bun test`, `bun build --compile` and `tsc` all honour `paths` over `exports`, so the dev loop needs no prebuild and only publishing needs `dist/`. Published consumers never see the repo tsconfig and fall back to `exports`. The CLI's own `tsconfig.json` is separate and never includes the libraries.

## Publishing

They release with the CLI's flow ([releasing.md](releasing.md)): a changeset on the pull request, the Release pull request bumps the version, and `.github/workflows/release.yml` publishes each package whose version npm doesn't have yet. Each library is versioned on its own; only `database-shell` and its platform packages are a fixed group.

`.github/scripts/npm-pack.sh` packs one package, and `npm-publish.sh` publishes the tarball. A package with `workspace:` dependencies packs with `pnpm pack`, which rewrites them to the versions in the repo (`npm pack` would ship `workspace:*` verbatim); so does one with `publishConfig.exports`, which only pnpm applies. Any other packs with `npm pack`, which keeps file modes, so the `bsql` binaries stay executable.

Per-package deviations, each with a reason:

- **`openapi-client`** regenerates its gitignored types first, then runs `scripts/build.ts`, which drives the TypeScript compiler API and copies the generated `.d.ts` into `dist/generated/` (tsc never emits its own inputs). `rewriteRelativeImportExtensions` fixes specifiers in emitted **JS**; TypeScript has no declaration-emit equivalent, so an `afterDeclarations` transformer rewrites them in the emitted **`.d.ts`** on the AST.
- **`sandbox`** calls Magic Containers with its own small `fetch` client (`src/api.ts`). The generated Zod client rejects the nulls the API sends for a sandbox's probes and endpoints.
- **`stream-import` and the `stream-import-<source>` adapters** build in order: each adapter takes `workspace:^` on the engine and builds against its `dist/`, with no source `paths` in `tsconfig.build.json` (resolving to source would violate `rootDir`). `stream-import/source` is the part an adapter needs, without the engine or Node. It and `stream-import-vimeo` export their source in this repo, since the CLI runs without a build, and `publishConfig.exports` puts `dist/` back on npm. The engine calls Stream with its own `openapi-fetch` client (`src/stream-client.ts`), typed by hand for the few calls it makes. The engine never imports an adapter, so a host that drives the engine can bring its own adapter without loading the others (the S3 adapter alone carries the AWS SDK).
- **`database-client`** is the simplest case: zero dependencies and no declaration transformer. `tsconfig.build.json` sets `include: ["src"]` to keep `examples/` out of the program. Because the program is scoped to `src`, the package cannot import its own `package.json`, which is why its default `User-Agent` is versionless.
- **`framework-detector`** follows `database-client`: zero dependencies, `include: ["src"]`. It is pure so the dashboard and the Sites control plane can run it in a browser or an Edge Script.

**Known gap:** `database-shell` ships only `bin/` while exporting `src/index.ts`, so its library API is broken for npm consumers. Fixing it needs a `dist` build, not a `files` tweak.

## The database stack

Everything database-related goes through `@bunny.net/database-client`. Read the package READMEs for the APIs; what follows is the reasoning you can't recover from them.

- **Server-side only.** An auth token is a bearer credential for the whole database and the client sends raw SQL. Never describe it as browser-compatible even though `fetch`-only code would technically run there, and note that a read-only token doesn't fix it. The correct pattern is an Edge Script, or `database-rest` behind an auth check, holding the token and exposing only intended queries.
- **Positional rows exist for a reason.** `runRaw()`/`batchRaw()` and the shell's rendering keep rows positional because object rows collapse duplicate column names.
- **Never leak error text through the REST surface.** `createRestHandler()` returns `{ message: "Internal error", code: "INTERNAL_ERROR" }` with a 500 and hands the real error to the optional `onError` hook, because a raw SQLite error would leak table names, column names and file paths.
- **Standalone `bsql` identifies itself** as `bunny-database-shell/<version>`.
- **Full-scan dot-commands** (`.count`, `.size`, `.dump`) ask first, since reads count against the quota.
- **`batch(..., { foreignKeys: false })` brackets `BEGIN`/`COMMIT` from outside.** The client owns the pragma, not the ORM: an ORM-emitted `PRAGMA foreign_keys=OFF/ON` lands inside the transaction, where SQLite ignores it, and table rebuilds and `ALTER TABLE` need enforcement genuinely off.

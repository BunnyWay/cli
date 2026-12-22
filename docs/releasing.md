# Building and releasing

## Runtime

The code targets Node 26, the current LTS (`@effect/platform-node`, Vitest). What ships runs on Node 22 and later, or as a standalone binary with no Node at all.

```sh
pnpm build:cli        # bundle → packages/cli/dist/bunny.mjs, one 3.3 MB file for Node 22+
pnpm build:binary     # and a standalone binary for this machine → packages/cli/dist/binaries/<target>/bunny
pnpm stage:cli        # lay the bundle out as the npm package a release publishes (packages/cli/dist/npm/cli)
```

The workspace packages export their TypeScript sources, so there is no `tsc` build: Node 26 runs them directly in development. What ships is the bundle (`packages/cli/scripts/build.ts`), and the binaries `bun build --compile` makes from it.

`db studio`'s web client is built first (`pnpm build:studio`) and embedded in the bundle, gzipped.

Bun is only a build tool for the CLI: the bundle, the binaries and the Edge bundle. Nothing in the CLI's packages depends on it. (The [libraries](libraries.md) use Bun for their tests and some builds.)

Startup, the median of 9 runs of `--help` and of a `--dry-run` that sends nothing, on an M-series Mac (Node 26.15, bun 1.3.1):

| Run as                                  | `--help` | `dns records add ... --dry-run` |
| --------------------------------------- | -------- | ------------------------------- |
| `node packages/cli/src/bin.ts` (source) | ~380 ms  | ~380 ms                         |
| `node dist/bunny.mjs` (the bundle)      | ~150 ms  | ~145 ms                         |
| the binary                              | ~140 ms  | ~145 ms                         |
| `node -e 0`, for scale                  | ~26 ms   |                                 |

Nearly all of the source run is Node loading and stripping types from a few hundred TypeScript modules, which bundling removes. The IR is a small part of what's left: reading and decoding it takes about 9 ms from source (2.5 ms to parse its 1.2 MB, 6 ms to decode), and about 12 ms in the bundle, where it's 0.6 MB of minified literal. Splitting it per group would save at most that, so it isn't split: one versioned, Schema-checked document is still what every consumer reads.

## What a release ships

| What           | Where                                                                                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm            | `@bunny.net/cli`: the bundle and a small wrapper (`packages/cli/bin/bunny.cjs`) that checks for Node 22+ and imports it. No dependencies, about 3 MB. `packages/cli/scripts/stage.ts` writes it; the workspace manifest stays private                                                                    |
| GitHub release | Ten standalone binaries, `bunny-<os>-<arch>[-musl][-baseline][.exe]`: macOS (arm64, x64), Linux glibc and musl (arm64, x64), Windows x64, and `-baseline` builds of the x64 ones for CPUs without AVX2. Compiled from the bundle; macOS ones re-signed ad hoc. With `SHA256SUMS` and a build attestation |
| `install.sh`   | Served at `https://cli.bunny.net/install.sh`. Picks this machine's binary from the latest (or a pinned) GitHub release, checks it against `SHA256SUMS`, and installs it to `~/.bunny/bin`                                                                                                                |

Until 1.0 the npm package was a wrapper with one `@bunny.net/cli-<platform>` package per binary as an optional dependency. Those packages are no longer published; deprecate them on npm after 1.0 ships (`npm deprecate "@bunny.net/cli-linux-x64@*" "Install @bunny.net/cli 1.0 or later"`, and the same for the other six).

## Releasing

Every published package in this repo, the CLI and the [libraries](libraries.md), releases the same way, from `main`, with [changesets](https://github.com/changesets/changesets) and `.github/workflows/release.yml`.

1. **A pull request that changes what people see adds a changeset**: `pnpm changeset`, pick the packages, the bump and a line for the changelog. One changeset per branch: rewrite its headline rather than adding a second. `@bunny.net/cli` and `@bunny.net/mcp` are a fixed group, so they always share a version (the MCP server reports it).
2. **Merging to `main`** makes the workflow open or update a "Release" pull request that runs `pnpm run version`: it applies the changesets, bumps the versions and writes the changelogs.
3. **Merging the Release pull request** publishes. The workflow compares each package's version with npm and runs a publish job for each one that changed. For the CLI it runs `pnpm generate` (no diff allowed) and `pnpm check`, bundles, installs the packed npm package on Node 22 and 26 and runs it, compiles the ten binaries, runs each Linux one in clean Ubuntu, Debian and Alpine containers and the macOS arm64 one on its runner, checking the exact `--version` output, and only then publishes `@bunny.net/cli` and creates the GitHub release `v<version>`.

Publishing uses npm trusted publishing (OIDC). A package's very first publish needs the `NPM_TOKEN` secret, since trusted publishing is set up per existing package (`.github/scripts/npm-publish.sh`). A version already on npm is skipped, so a failed run can be run again.

### Prereleases (`next`)

Pushing a `v<version>-next.<n>` tag publishes that commit's `@bunny.net/cli` to npm's `next` tag, with the version from the tag. The commit has to be on `v1`:

```sh
git fetch origin v1
git tag v1.0.0-next.0 origin/v1
git push origin v1.0.0-next.0
npm install -g @bunny.net/cli@next
```

It publishes nothing else: no library, no binary and no GitHub release, so npm's `latest`, install.sh and the v0.x CLI's update notice stay on the stable version. Count `<n>` up for each one; npm never takes a version twice. The changesets stay unapplied until the real release.

To check the npm package locally, without publishing anything:

```sh
pnpm build:cli && pnpm stage:cli
cd packages/cli/dist/npm/cli && npm pack
mkdir /tmp/try && cd /tmp/try && npm init -y
npm install <the .tgz>
npx bunny --version
```

And a Linux binary, in the container its users have:

```sh
bun packages/cli/scripts/build.ts --skip-bundle --compile bun-linux-arm64-musl
docker run --rm -v "$PWD/packages/cli/dist/binaries/bun-linux-arm64-musl:/smoke" alpine:3.21 \
  sh -c 'apk add -q libstdc++ libgcc && /smoke/bunny --version'
```

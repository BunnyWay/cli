# AGENTS.md

Guidance for coding agents working in this repo. Humans start at [CONTRIBUTING.md](CONTRIBUTING.md); the design is in [docs/architecture.md](docs/architecture.md).

## What this is

The bunny.net CLI and MCP server, mostly generated. `generator/` reads pinned OpenAPI specs (`specs/`) and a per-product overlay (`generator/overlay/<product>.ts`) and writes one versioned document, the IR (`packages/ir/src/generated/ir.json`), plus typed TypeScript. Every package reads the IR, never the specs. Stack: TypeScript on Node 26 (run directly, no build), Effect 4, pnpm workspaces, Vitest, Biome.

v1 replaces the v0.x CLI that used to live in this repo. Until 1.0.0 is on npm, breaking changes inside v1 are fine: don't add migrations, shims or deprecated aliases. Compatibility with the v0.x CLI's files (`~/.config/bunnynet.json`, `.bunny/` links via `bunny migrate`, site state files, script asset markers) is deliberate; keep it.

The repo also holds the standalone libraries published on their own (`openapi-client`, `database-*`, `sandbox`, `stream-import*`, `framework-detector`, `scriptable-dns-types`). They have their own tooling and none of the rules below apply to them: see [The libraries](#the-libraries).

## Commands

```sh
pnpm generate                    # after ANY overlay or generator change; commit what it writes
pnpm check                       # tsc + biome + vitest + spec lint: run before saying you're done
pnpm vitest run <path>           # one test file
pnpm format                      # biome --write
pnpm bunny <args> --dry-run      # the CLI from source; --dry-run reads but never writes
```

Never run a command that writes to a real bunny.net account without `--dry-run` unless the user asked for it.

## Package layers

Dependencies only point down. Only `packages/cli` may import Node.

```
packages/cli        the bunny binary: flags, prompts, output, live adapters (Node lives here)
packages/mcp        MCP tools, transport-free          apps/mcp-edge: MCP as an Edge Script
packages/config     bunny.jsonc
packages/domain     business objects (one folder each), deploy engine, ports to this machine
packages/catalogue  generated commands, codecs, Api/Files ports, shaping
packages/ir         the IR Schema and document
```

## Rules

- **Never edit generated files.** `**/generated/**`, `ir.json`, `packages/config/bunny.schema.json` and `docs/reference/**` come from `pnpm generate`. Change the overlay or the generator instead.
- **Don't hand-write command handlers.** A new endpoint needs nothing but `pnpm generate`. Naming, flags, columns, prompts, secrets: the overlay. Several calls or resources: a business object (data in `objects` in the overlay, behaviour in `packages/domain/src/<name>/`). Use the "Where new code goes" table in `docs/architecture.md`.
- **Data before code.** In a business object, use overlay data wherever the "Data or handler" table in `docs/architecture.md` allows; name a handler only for what data can't say.
- **Business object folders** have `model.ts` (Schema, invariants, pure), `mapping.ts` (wire shapes in, the only file that knows them), `usecases.ts` (effects through ports; no printing, prompting or Node), `index.ts` (handlers). `boundaries.test.ts` enforces the import rules.
- **This machine is ports.** Programs, git, files, the browser, waiting: declare `needs` on the action, use the ports in `packages/domain/src/kernel/ports`, wait with `waitFor`. Never spawn, fetch or touch `fs` from domain code.
- **Secrets never leak.** Keys, tokens and passwords stay out of output, `--verbose`, plans, results and MCP answers. Mark fields in the overlay (`secretFields`, `secrets`, `unprinted`, `withheldBodies`).
- **Overlay ownership.** Each `generator/overlay/<product>.ts` belongs to a product team (`.github/CODEOWNERS`). Keep a change in the product it's about; shared fields are imported between files, not copied.
- **Tests per building block**, not per command. Overlay-only changes usually need none. See `docs/testing.md`.
- **Architecture changes start in the doc.** If a rule in `docs/architecture.md` ("Decisions") needs to change, change it there in the same pull request.
- **Docs move with code.** A new user-visible behaviour updates `docs/cli.md` or `docs/mcp.md`; closing a gap deletes its line in `docs/status.md`. User-visible changes need a changeset (`pnpm changeset`; `@bunny.net/cli` and `@bunny.net/mcp` always share a version), one per branch.

## Where to look

| Need                                            | Read                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| Which kind of change, and the recipe            | `CONTRIBUTING.md`, then `docs/overlay.md`                                      |
| An overlay key's exact shape                    | `generator/overlay/types.ts` (commented)                                       |
| A business object to copy                       | `packages/domain/src/pullzones/` or `databases/` (small); `sites/` (composite) |
| How a product family is modelled                | `docs/products.md`                                                             |
| Which test to write                             | `docs/testing.md`                                                              |
| A term                                          | `docs/glossary.md`                                                             |
| What the bunny.net APIs do that specs don't say | `docs/platform-traps.md`                                                       |
| Releasing, the bundle and the binaries          | `docs/releasing.md`                                                            |

## The libraries

Everything else in `packages/` is a standalone library from the v0.x repo: TypeScript tested with Vitest (`openapi-client` and `stream-import*` still use Bun's test runner), built with `tsc`, no Effect, no IR. In-repo they resolve each other from source through `tsconfig.libs.json` `paths`. Keep their style when you touch them; don't move CLI rules onto them, and don't make the CLI's packages import them from source. Two exceptions: `database-studio`, which isn't published (the CLI serves `db studio` with it), and `stream-import-vimeo`, which `stream import` lists Vimeo with; keep that one and `stream-import/source` free of Node and of TypeScript syntax Node can't strip.

```sh
pnpm check:libs                  # openapi-client types, tsc over every library, their tests
pnpm lint:prettier               # their Markdown (Biome formats everything else)
```

`docs/libraries.md` has the package list, how each one builds and publishes, and the database rules.

Project skills in `.claude/skills/` walk through the common changes step by step: `overlay-change`, `add-business-object`, `add-api`.

Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Bun automatically loads .env, so don't use dotenv.

## Runtime

- `Bun.serve()` for HTTP servers (used by auth login callback). Don't use `express`.
- `Bun.spawn()` for subprocesses (opening browsers). Don't use `execa`.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile where applicable.

## Testing

Use `bun test` to run tests.

```ts
import { test, expect, describe } from "bun:test";

test("example", () => {
  expect(1).toBe(1);
});
```

`packages/cli/test/snapshots/` pins the output of `bunny scripts` and the help text of every namespace. When a command, a flag or a description changes, `bun test` fails there until the snapshots are regenerated with `UPDATE_SNAPSHOTS=1 bun test packages/cli/test/snapshots/snapshots.test.ts`; read the diff before keeping it. Its `README.md` explains the snapshots and how to add a scenario.

## Monorepo structure

This is a Bun workspace monorepo. Its main packages, plus one package per Stream import source adapter:

- `packages/openapi-client/` (`@bunny.net/openapi-client`): standalone, type-safe OpenAPI client, zero CLI deps
- `packages/config/` (`@bunny.net/config`): shared Zod schemas, types, and JSON Schema for `bunny.jsonc`
- `packages/database-shell/` (`@bunny.net/database-shell`): standalone SQL shell engine (REPL, formatting, masking)
- `packages/sandbox/` (`@bunny.net/sandbox`): standalone sandbox SDK (create, file buffering, command exec, port exposure) over Magic Containers + SSH
- `packages/stream-import/` (`@bunny.net/stream-import`): headless Stream import engine, published to npm; `packages/stream-import-<source>/` hold one adapter each (vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove)
- `packages/effect-kit/` (`@bunny.net/effect-kit`): headless foundations for command families on Effect v3 (API failures, the client accessor and transport, host services, test helpers), private
- `packages/scripting/` (`@bunny.net/scripting`): the Edge Scripting model behind `bunny scripts` on Effect (domain, ports, use cases, adapters over the generated clients), at `@bunny.net/scripting/pullzone` the pull zones and hostnames those commands read, and a pull zone's origin and edge rules, and at `@bunny.net/scripting/storage` the account's storage zones, a zone's marker and the sync of a directory's files to a storage zone, both of which `bunny scripts deploy` uses for a project with `scripts.assets`, private
- `packages/storage-client-effect/` (`@bunny.net/storage-client-effect`): a client for the files of one storage zone over `HttpClient` (list, upload, download, remove), written from the source of `@bunny.net/storage-sdk` and imported by one adapter of the scripting package, on which the adapter of a zone's marker is built, private
- `packages/cli/` (`@bunny.net/cli`): the CLI, depends on all of them (on the storage client only through the scripting package)

## Project conventions

- See `AGENTS.md` for full architecture documentation.
- Commands use `defineCommand()` from `packages/cli/src/core/define-command.ts`.
- Namespaces use `defineNamespace()` from `packages/cli/src/core/define-namespace.ts`.
- Resolve config via `resolveConfig(profile, apiKey, verbose)` — always pass `profile` and `apiKey`; pass `verbose` so credential-source debug lines respect the flag.
- Use `formatTable()` / `formatKeyValue()` from `packages/cli/src/core/format.ts` for non-JSON output.
- Handle `--output json` first in every handler, then pass `output` to format functions.
- Use `logger` from `packages/cli/src/core/logger.ts` for all user-facing output.
- Import `prompts` from `packages/cli/src/core/ui.ts`, never from the `prompts` package directly: the wrapper refuses to prompt when stdin is not an interactive terminal (the raw library spins at 100% CPU on a closed stdin). Piped prompt answers are deliberately unsupported; flags and `--force` are the automation contract. `prompts.inject()` in tests still works.
- `confirm()` is a gate by default: if stdin closes before an answer it throws, so the command exits non-zero. Pass `optional: true` only for offer-style prompts (link this directory? save to .env?) where declining is a normal outcome and the command should continue.
- Throw `UserError` for expected errors.
- Import CLI-internal modules with the `@/` alias (`@/core/logger.ts`), not `../` chains. Same-directory `./` imports stay relative. CLI only: the published packages build with `tsc`, which does not rewrite `paths`.
- Import API clients from `@bunny.net/openapi-client`, not relative paths. Import generated types from the per-API entrypoints (`@bunny.net/openapi-client/<spec>`, e.g. `@bunny.net/openapi-client/core`); the older `generated/<spec>.d.ts` paths remain supported.
- Use `clientOptions(config, verbose)` from `packages/cli/src/core/client-options.ts` when creating API clients in command handlers that are not yet on the tools layer. `core/tools-boundary.test.ts` is a ratchet: new command files must not create clients; put the API work in `packages/cli/src/tools/` (`defineTool`) and wrap it with `defineToolCommand()` from `packages/cli/src/core/define-tool-command.ts` (prepare -> confirm -> run -> after -> render). Tools never prompt or print; prompts and confirmations live in `prepare`.
- Two client stacks coexist while the CLI moves to Effect, family by family, starting with `bunny scripts`. A family that has not moved follows the rules above. A command on Effect is defined with `effectCommands()` from `packages/cli/src/core/effect/define-effect-command.ts`, checks the login with `requireLogin`, prints through `Output`, fails with tagged errors mapped in its family's error table, and reaches the API through its family's package, never by importing a generated client. Generated types stay in adapters; the model inside a family's package defines its own. `AGENTS.md` "Effect commands" has the rules, and `core/effect/boundary.test.ts` enforces the import directions.
- Database commands use v2 API endpoints (`/v2/databases/...`).
- Apps (Magic Containers) commands use `bunny.jsonc` as the single source of truth. App ID is stored in the config (no separate manifest file). Use `resolveAppId()` and `resolveContainerId()` from `packages/cli/src/commands/apps/config.ts`. Types and conversion functions come from `@bunny.net/config`.
- Prefer generated schema types over inline primitives. Use `Pick<components["schemas"]["TypeName"], "field1" | "field2">` instead of `{ field1: string; field2: number }`. Only fall back to `string`, `any`, or `number` when no generated type exists.

## Documentation

When adding, changing, or removing commands or flags, update `packages/cli/README.md` (user-facing command docs and examples). That is the command reference.

`AGENTS.md` documents architecture, conventions, and non-obvious decisions. Update it only when you change a _rule_, not when you add a command. It deliberately holds no command reference and no file listing: those duplicated the READMEs and the filesystem, and went stale.

## Review

The reviewers are defined in `reviewer/`, one `.md` per specialism, each a system prompt. `reviewer/README.md` holds the rules all of them follow and the requirements that are not up for review. They cover the Edge Scripting CLI (`bunny scripts`) and its rewrite onto Effect v3, and the shared foundations the rest of the CLI will reuse. Read the relevant file before dispatching; it tells you what that reviewer already considers settled.

| reviewer    | file                     | send it                                                                                |
| ----------- | ------------------------ | -------------------------------------------------------------------------------------- |
| CLI surface | `reviewer/cli.md`        | any change to a command's flags, output, errors, prompts or exit codes                 |
| Effect      | `reviewer/effect.md`     | Effect code, layer wiring, a changed error channel, use of the generated clients       |
| DDD         | `reviewer/ddd.md`        | a domain type, a port, a use case, a new package or a moved boundary                   |
| Test        | `reviewer/test.md`       | new behaviour, a new port or adapter, a contract, a snapshot, a test helper            |
| TypeScript  | `reviewer/typescript.md` | new casts, a widened type, anything touching `any`, a lint or tsconfig change          |
| Security    | `reviewer/security.md`   | anything touching the API key, script secrets, `init`, spawned processes, dependencies |
| Compliance  | `reviewer/compliance.md` | every change: registration sites, the ratchets, the house rules                        |
| Prose       | `reviewer/prose.md`      | a plan, any README, doc, changeset, commit message or user-facing string               |

### When to review

- **A plan, before implementing it.** Cheaper than reviewing the code that came from a wrong plan.
- **A change, before handing it over.** With the gate already green (`bun run lint:ci`, `bun run typecheck`, `bun test`, and `bun scripts/check-scripting-scope.ts` for scripting work); reviewers read code, not broken builds.

Not every change needs all of them. Send the two or three whose specialisms the change touches, plus Compliance. A reviewer with nothing to say costs a round and teaches nothing.

### How to dispatch

Reviewers run as herdr agents when herdr is available (`HERDR_ENV=1`); the panes hold context from previous rounds.

```sh
herdr agent list                      # who exists, and their status
herdr agent prompt <name> "$BRIEF"    # dispatch
herdr agent wait <name>               # blocks until idle, done or blocked
herdr agent read <name>               # read the verdict
```

Use `herdr agent wait`, not a hand-rolled polling loop. Write the brief to a file and pass it as `"$(cat …)"`: a double-quoted prompt containing backticks executes them.

Without herdr, spawn one subagent per reviewer with `reviewer/README.md` and the reviewer's file as the first part of its prompt and the brief as the second. It starts with no memory of earlier rounds, so the brief must carry what was settled.

Verdicts are written to `.reviews/<topic>-<plan|impl>-<reviewer>[-vN].md` so the next round can read what was found and what was folded. The directory is gitignored: a verdict lives as long as its review, and what it changed lands in the tree.

### What a brief must carry

- **What changed**, by file, and what the gate says now. For a plan, the plan itself or its path.
- **What you measured**, with the numbers and the commands: reviewers verify claims, and an unmeasured assertion wastes their round and yours.
- **What changes for a user**, listed: every difference in `bunny scripts` behaviour the change makes on purpose. Anything a reviewer finds that is not on the list is a finding.
- **What you decided alone**, flagged for challenge.
- **What you got wrong on the way**, if anything. A reviewer who knows where you already slipped looks in the right places.

### After the verdicts

Fold all of them before re-dispatching, and say in the next brief what you folded and what you rejected.

- **A fold that loses a true finding is worse than no fold**: it converts an open item into a settled one.
- **Verify a reviewer's claim before folding it.** They are wrong sometimes, and a plan built on an unverified finding sends the next person to fix what is not broken.

Rounds continue until the reviewers you sent return READY. More than four usually means the plan is wrong rather than the code.

### Keep the reviewer files fresh

The files in `reviewer/` name modules, tests and behaviours, and record rulings as settled fact. When a change moves a path they name, revisits a ruling or changes what a guard asserts, fix the file in the same change. When a review round settles a decision, record it in the reviewer file it belongs to, dated, with its reason.

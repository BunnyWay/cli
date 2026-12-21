# Contributing

Most of the CLI is generated, so most changes are a few lines of data in one overlay file, not new code. This page gets you set up, shows you around, and helps you find which kind of change you're making. The details live in [docs/](docs/README.md).

## Setup

```sh
nvm use                       # Node 26, from .nvmrc
npm install -g pnpm@10.23.0   # the version in package.json's packageManager
pnpm install
pnpm bunny --help             # the CLI from this checkout
pnpm check                    # types, lint, tests, spec lint: should pass before you change anything
```

Commands that call the API use the key from `pnpm bunny login` (saved in `~/.config/bunnynet.json`, shared with the v0.x CLI), `BUNNYNET_API_KEY`, or `--api-key`. Add `--dry-run` to anything that changes the account: it reads, but never writes. Tests never need a key.

You'll need [Bun](https://bun.sh) to build the release bundle and the Edge Script bundle (`pnpm build:cli`, `pnpm build:edge`), and to work on the standalone libraries (`database-*`, `openapi-client`, `sandbox`, `stream-import*`, …), which test with it. Nothing in the CLI's packages depends on it. This page is about the CLI; the libraries have [their own page](docs/libraries.md).

## The mental model

```mermaid
flowchart LR
  specs["specs/*.json<br/>OpenAPI, pinned"] --> gen["generator/"]
  overlay["generator/overlay/<br/>names, prompts, objects"] --> gen
  gen --> ir[("packages/ir<br/>ir.json")]
  gen --> typed["generated TypeScript<br/>never edited"]
  ir --> pkgs["catalogue → domain → config, mcp → cli"]
```

1. **Specs** are each product's OpenAPI document, pinned in `specs/`. We don't edit them.
2. **The overlay** says what a spec can't: what to call each operation, which columns to show, what to ask for, which fields are secret, and the **business objects** built from several API calls.
3. **The generator** reads both and writes the **IR** (`packages/ir/src/generated/ir.json`), plus typed TypeScript beside it. It refuses anything it can't stand behind: an unnamed operation, a field the spec doesn't have, a flag clash.
4. **The packages** read only the IR. Generated commands and business-object actions run through the same stages, so they get the same prompts, dry runs, output and exit codes for free.

New words? The [glossary](docs/glossary.md) has every term these docs use.

## A map of the repo

| Path                         | What's there                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `specs/`                     | Pinned OpenAPI specs, and the Spectral rules (`specs/rules/`) they're linted against                          |
| `generator/`                 | `generate.ts` (the entry point), the emitters (`emit/`), the checks (`checks/`), the docs writer (`docs.ts`)  |
| `generator/overlay/`         | One file per product (`dns.ts`, `cdn.ts`, `storage.ts`, …), `types.ts` (the overlay's shape, with comments)   |
| `generator/overlay/content/` | Long tables and templates as plain files: Dockerfiles, DNS presets, code snippets                             |
| `packages/ir`                | The IR's Schema and the generated document                                                                    |
| `packages/catalogue`         | Every API operation as a command: input codecs, `execute`, the `Api` and `Files` ports, output shaping        |
| `packages/domain`            | Business objects, one folder each (`sites/`, `scripts/`, …), the deploy engine, and the ports to this machine |
| `packages/config`            | `bunny.jsonc`: parsing, environments, `${...}` references, ids written back                                   |
| `packages/mcp`               | The MCP tools, with no transport                                                                              |
| `packages/cli`               | The `bunny` binary: flags, prompts, output, the live adapters for this machine                                |
| `apps/mcp-edge`              | The MCP server as an Edge Script                                                                              |
| `examples/`                  | `bunny.jsonc` projects to try `bunny deploy` on                                                               |
| `docs/reference/`            | Generated from the IR. Never edit by hand                                                                     |

Each package has a short README listing its files. Anything under a `generated/` folder, `ir.json`, `bunny.schema.json` and `docs/reference/` is written by `pnpm generate`: change the overlay or the generator instead.

## The loop

```sh
# 1. edit generator/overlay/<product>.ts, or a business object in packages/domain
pnpm generate                    # 2. rebuild the IR and everything generated from it
pnpm check                       # 3. types, lint, tests, spec lint
pnpm bunny <command> --dry-run   # 4. try it
```

Commit what `pnpm generate` writes along with your change. CI runs it again and fails if anything generated is out of date.

Other scripts you'll meet:

| Script                  | Does                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm generate --fetch` | Refresh the pinned specs from their published URLs first                                        |
| `pnpm format`           | Biome, with fixes                                                                               |
| `pnpm test`             | Vitest only (`pnpm vitest run <path>` for one file)                                             |
| `pnpm mcp`              | The MCP server over stdio; `pnpm mcp:smoke` checks it lists and calls tools                     |
| `pnpm lint:specs`       | Lint the pinned specs against the baseline ([spec-procedure.md](docs/spec-procedure.md))        |
| `pnpm record`           | Re-record real API answers for the contract tests ([contract-tests.md](docs/contract-tests.md)) |
| `pnpm changeset`        | Describe a user-visible change for the changelog (see [Pull requests](#pull-requests))          |

## Which change are you making?

```mermaid
flowchart TD
  start(["I want to..."]) --> q1{"Call an endpoint<br/>that has no command?"}
  q1 -->|"yes"| gen["Nothing to write.<br/>pnpm generate picks it up from the spec"]
  q1 -->|"no"| q2{"Change how a command<br/>looks or behaves?"}
  q2 -->|"name, flags, columns,<br/>prompts, agent tool"| ov["Your product's overlay file"]
  q2 -->|"no"| q3{"A group of related<br/>settings on one resource?"}
  q3 -->|"yes"| tog["A settings entry<br/>in the overlay"]
  q3 -->|"no"| q4{"Something that spans<br/>several resources or calls?"}
  q4 -->|"yes"| obj["A business object:<br/>overlay objects + packages/domain"]
  obj --> q7{"Runs a program, reads git,<br/>opens a browser, waits?"}
  q7 -->|"yes"| needs["needs on the action,<br/>a use case over the local ports"]
  q4 -->|"no"| q5{"Manage it from<br/>bunny.jsonc?"}
  q5 -->|"yes"| dep["A deploy block on<br/>its business object"]
  q5 -->|"no"| q6{"The spec is wrong?"}
  q6 -->|"yes"| gap["An overlay workaround<br/>and a report upstream"]
  q6 -->|"no"| iface["An interface change:<br/>packages/cli or packages/mcp"]
```

Then follow the matching recipe in [docs/overlay.md](docs/overlay.md):

| You want to                                 | Recipe                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| Name, hide or rename a command or flag      | [Commands](docs/overlay.md#commands)                                   |
| Group settings, or tame a huge request body | [Settings and large bodies](docs/overlay.md#settings-and-large-bodies) |
| Add a command that does several things      | [Business objects](docs/overlay.md#business-objects)                   |
| Manage something from `bunny.jsonc`         | [bunny.jsonc](docs/overlay.md#bunnyjsonc)                              |
| Work around a wrong spec                    | [When the spec is wrong](docs/overlay.md#when-the-spec-is-wrong)       |
| Add a whole product's API                   | [A new API](docs/overlay.md#a-new-api)                                 |

If you find yourself writing a command handler by hand, stop: it almost certainly belongs in one of the boxes above. "Where new code goes" in [architecture.md](docs/architecture.md#where-new-code-goes) has the full table.

### A first change, end to end

Say the DNS team wants a new column in `bunny dns records list`:

1. Open `generator/overlay/dns.ts` and add the field to `views.DnsRecordModel`.
2. Run `pnpm generate`. If the field isn't in the spec's model, it fails and says so.
3. Run `pnpm bunny dns records list example.com` to see it, then `pnpm check`.
4. Commit the overlay change with the regenerated `ir.json` and reference docs.

No test is needed: `every-command.test.ts` already covers every command's help, and views are checked against the spec by the generator.

## Tests

Add a test for a new building block, not for every command built from existing ones. Overlay-only changes usually need none. [docs/testing.md](docs/testing.md) says which test to write for which change, lists every generator check, and has the fakes (`apiInMemory`, the CLI harness's fake machine) you'll use.

Never run a test or a manual check that writes to a real account without `--dry-run` unless you mean it, and clean up what you make.

## Pull requests

- **Keep it small.** One kind of change per pull request is easiest to review.
- **CI must pass**: `pnpm generate` leaves no diff, `pnpm check` passes, and the CLI and Edge bundles build.
- **Add a changeset** if people using the CLI will notice: `pnpm changeset`, pick `@bunny.net/cli` (`@bunny.net/mcp` follows its version), choose the bump and write a line for the changelog. One per branch. Leave the CLI's other workspace packages out; they're never published. Docs-only and internal changes need none.
- **Breaking changes are fine until 1.0.0 ships.** Don't add migrations or compatibility shims inside v1. Compatibility with the v0.x CLI (its config file, `.bunny/` links via `bunny migrate`, site state files) is deliberate and documented where it applies.
- **Review** follows `.github/CODEOWNERS`: each overlay file, content folder and pinned spec goes to its product team, and the generator and packages to the CLI team. Because generated files live under `packages/`, an overlay change also asks the CLI team today.

Merging to `main` opens a "Release" pull request from the changesets; merging that publishes. See [docs/releasing.md](docs/releasing.md).

## Where to read next

| Read                                             | When                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| [docs/architecture.md](docs/architecture.md)     | You're changing a package, adding a business object, or want the why |
| [docs/overlay.md](docs/overlay.md)               | You're changing an overlay file                                      |
| [docs/testing.md](docs/testing.md)               | You're writing a test or a generator check                           |
| [docs/spec-procedure.md](docs/spec-procedure.md) | You're on a product team changing your spec                          |
| [docs/README.md](docs/README.md)                 | Everything else                                                      |

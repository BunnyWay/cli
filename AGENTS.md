# AGENTS.md: bunny.net CLI

Architecture and conventions for the bunny.net CLI monorepo. This file covers **how to work on this codebase**: the rules, the layering, and the decisions you cannot infer by reading the source.

It deliberately does **not** document what each command does or list every file. Those rot. For command behaviour read `packages/cli/README.md` (or run `bunny <cmd> --help`); for a package's public API read that package's README; for the file layout run `ls`.

---

## Overview

`bunny` is a CLI for bunny.net services (CDN, DNS, Edge Storage, Edge Scripting, Magic Containers, Sites, Databases). TypeScript on the Bun runtime, an Effect root with its own parser and help, profile-based auth.

---

## Runtime & tooling

Bun replaces the entire Node.js toolchain: no separate transpiler, bundler, test runner, or executable packager. `tsconfig.json` exists only for editor type-checking (`tsc --noEmit`).

| Concern          | Command                                         |
| ---------------- | ----------------------------------------------- |
| Run              | `bun run packages/cli/src/index.ts <command>`   |
| Watch            | `bun --watch packages/cli/src/index.ts`         |
| Test             | `bun test`                                      |
| Type-check       | `bun run typecheck` (`tsc --noEmit`)            |
| Compile          | `bun build packages/cli/src/index.ts --compile` |
| Regenerate types | `bun run openapi:generate`                      |

Platform primitives: `Bun.serve()` (auth callback server), `Bun.spawn()` (browsers, subprocesses), `Bun.file`, `Bun.Glob`, auto-loaded `.env`.

### Packages we deliberately do not use

- No `dotenv`: Bun loads `.env` automatically.
- No `execa`: use `Bun.spawn()` or `Bun.$`.
- No `express` or `node:http`: use `Bun.serve()`.
- No `ink` or `react`, and no prompt or spinner library: prompts are `@effect/cli`'s Prompt module behind `core/terminal/ask.ts`, the spinner is ours, colours are `chalk`.
- No `yargs`, `commander` or `clipanion`: the parser and help are ours (`core/cli-spec/`).
- No `cosmiconfig`: config resolution is hand-rolled to match the Go CLI's behaviour.
- No `@libsql/client`: `@bunny.net/database-client` is our own and everything database-related goes through it.

---

## Packages

Bun workspace monorepo. Run `ls packages/` for the authoritative list; the platform-specific binary packages (`cli-*`, `database-shell-*`) hold only a `package.json` plus a compiled binary and are published by CI.

| Package                           | Published | Purpose                                                                                      |
| --------------------------------- | --------- | -------------------------------------------------------------------------------------------- |
| `@bunny.net/cli`                  | yes       | The CLI. Depends on everything below.                                                        |
| `@bunny.net/openapi-client`       | yes       | Type-safe API client generated from OpenAPI specs. Zero CLI deps.                            |
| `@bunny.net/database-client`      | yes       | SQL client for Bunny Database. `fetch`-only hrana-over-HTTP. Zero deps.                      |
| `@bunny.net/database-shell`       | yes       | Standalone SQL shell engine (REPL, dot-commands, formatting, masking). Binary: `bsql`.       |
| `@bunny.net/sandbox`              | yes       | Sandbox SDK over Magic Containers provisioning plus an SSH/SFTP transport.                   |
| `@bunny.net/scriptable-dns-types` | yes       | Ambient declarations for the Scriptable DNS runtime globals. Types only.                     |
| `@bunny.net/database-rest`        | no        | Mountable REST surface over a database.                                                      |
| `@bunny.net/database-adapter`     | no        | Introspection and adapter layer shared by studio and REST.                                   |
| `@bunny.net/database-openapi`     | no        | OpenAPI description of the REST surface.                                                     |
| `@bunny.net/database-studio`      | no        | Local web UI served by `db studio`.                                                          |
| `@bunny.net/config`               | no        | Zod schemas, types, and JSON Schema for `bunny.jsonc`.                                       |
| `@bunny.net/effect-kit`           | no        | Headless foundations for command families on Effect: API failures, clients, host services.   |
| `@bunny.net/scripting`            | no        | The Edge Scripting model behind `bunny scripts` on Effect, and the pull-zone context.        |
| `@bunny.net/stream-import`        | yes       | Headless Stream import engine: discovery, dedup, collection mapping, fetch, resumable state. |
| `@bunny.net/stream-import-<src>`  | yes       | One source adapter per package: vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove.    |

Each package's README is the reference for its public API. Do not restate it here.

`packages/` also contains `actions/`, `app-config/`, and `project-config/`: empty, git-ignored leftovers holding only a stale `node_modules`. They are not workspace members and can be deleted.

---

## Layout & layering

```
packages/cli/src/
├── index.ts       # entry point: shebang + runCli()
├── main.ts        # the Effect root: globals, landing, dispatch, failures, exit codes
├── root/          # family registry, trees, native leaves, root failures, error reporting
├── core/          # shared internals: parser, help, terminal, effect edge, logger, format, errors
├── config/        # profile/config file schema, resolution, paths
├── catalogue/     # the runner for generated commands, and API clients by name
├── tools/         # frozen: headless API work a few commands still run; nothing new goes here
└── commands/      # one directory per domain
```

- **One command per file.** Each file in `commands/` exports one leaf (`toLeaf(...)`); a family's `family.ts` assembles its leaves into a `group()` tree.
- **Every top-level command** is an entry in `root/families.ts` with a lazy `tree`, loaded when it is called.
- **Import CLI-internal modules with `@/`, not `../`.** The root `tsconfig.json` maps `@/*` to `packages/cli/src/*`; `bun run`, `bun test`, `bun build --compile`, and `tsc` all honour it. Repo-root assets the CLI embeds at bundle time have their own mappings, `@templates/*` and `@skills/*`, so no import climbs out of the package on a `../` chain. Same-directory `./` imports stay relative, and so does the CLI's own `package.json`. The aliases are CLI-only: the published packages emit through `tsc`, which does not rewrite `paths` on emit.
- **`commands/` do not create API clients.** A command reaches an API with `call("<id>", input)` (`catalogue/operation.ts`), naming an operation from an overlay's `commands` or `calls`; a family with a package of its own (scripting) goes through that package. An API with no Effect client yet (Stream, Database v2, the storage SDK) runs inside `fromLegacy`.
- **`core/` never imports from `commands/`.** Layering is one-way. When two domains need the same vocabulary, lift it into `core/` and re-export, do not import upward or duplicate.
- **Keep `core/` mostly flat.** A cohesive reusable feature spanning several files may take a subdirectory (`core/hostnames/`).
- **Error classes live in the SDK.** `UserError` and `ApiError` come from `@bunny.net/openapi-client` because the SDK needs them; `core/errors.ts` re-exports them and adds the CLI-only helpers (`unauthorizedError`, `errorMessage`). Throw `UserError` with a hint rather than adding subclasses. Commands on the Effect bridge do not throw them: see "Effect commands".

---

## Commands

Every command is a native leaf: a family's Effect command (`native()` for one use case, `nativeFlow()` for a command that interleaves prompts, output and several calls) turned into a leaf by `toLeaf(command, specs)` from `root/native.ts`. `specs` describes the flags and positionals once, as plain data (`core/cli-spec/spec.ts`); the parser (`core/cli-spec/parse.ts`) and the help (`core/cli-spec/help.ts`) both read it.

- **Parsing is ours.** `--x v`, `--x=v`, short aliases, `--no-x` (on any flag: a text flag reads `false`), `--`, lists (repeat the flag, or commas unless the spec says `whole`), numbers, choices, required flags and defaults. A text flag with `bare` takes that value when given alone (`--build`). A single-valued flag given twice arrives as an array, and a positional may also be given as a flag, both as yargs did. Unknown flags get a "did you mean".
- **A group is data.** `group(describe, commands, { aliases, hidden, default, examples })` from `root/tree.ts`; a leaf entry is a loader, so a run imports only the leaf it calls. A group with a `default` runs it for words it does not know (`stream import --source vimeo`).
- **Verb naming.** `list` (alias `ls`), `show`, `create`, `update`, `delete` (alias `rm`), `link`/`unlink`. Keep a family's existing aliases when moving it.

---

## Effect commands

`packages/cli/src/core/effect/` is the CLI's edge for command families on Effect v3, and `@bunny.net/effect-kit` holds what such a family needs below the CLI. Neither names a family: `core/effect/fixture/` is a family that is not scripting, mounted only by its test, and it must keep working without an edit to the shared code.

### `effectCommands(family)`

A family calls it once with its layer and the error entries its commands share, and defines each command through the result. The root parses, prints help and reports failures for every command the same way, under `--output json` too.

```typescript
const family = effectCommands({
  layer: (args) => Layer.provideMerge(widgetsLayer(zoneAccess), edgeLayer(args)),
  errors: {
    ...sharedErrors,
    WidgetNotFound: (failure: WidgetNotFound) => ({
      message: `Widget ${failure.id} not found.`,
      status: 404,
    }),
  },
});

export const showCommand = family.native<{ id: number }>()({
  command: "show <id>",
  describe: "Show a widget.",
  prepare: (args) => Effect.as(requireLogin, args.id), // flags in; may prompt, may read
  program: (id) => Effect.flatMap(Widgets, (widgets) => widgets.get(id)), // the use case: no prompt, no output
  render: (widget) =>
    Effect.flatMap(Output, (output) => output.log(`${widget.Id}  ${widget.Name}`)),
  json: (widget) => ({ id: widget.Id, name: widget.Name }),
  errors: {},
});
export const showLeaf = toLeaf(showCommand, {
  positionals: { id: { ...positional.number("id", "Widget ID"), required: true } },
});
```

The snippet is the fixture's `show`, shortened; `core/effect/fixture/widgets.ts` has the whole family. The fixture keeps its adapter layer beside its commands and hands the client's own type through its service; a real family keeps the layer in its package and returns its own domain types.

- **`native`** is a command that is one use case: `prepare` turns flags into the input (it may prompt and read, and returns `Declined` when the person declines a confirmation), `program` is the use case, `render` prints text, `json` builds the `--output json` document, `exitCode` may return 1 to exit non-zero after the output is printed in full, and `after` runs once the output is printed, in every format but JSON. One exception is recorded, not a pattern to copy: `scripts show` reads its hostnames in `prepare`, because a warning about a pull zone that cannot be read has to reach stderr in every format and no stage after `program` may print under `--output json`. A second command that needs this is the moment to give the bridge a way to carry warnings in the result and print them in every format.
- **`nativeFlow`** is for a command that interleaves prompts, output and several use cases (`create`, `init`): one effect that prints its own text and returns the result `json` builds the document from.
- **Use cases never prompt and never print**, and the types hold it: `program` is not accepted if it requires `Prompt`, `Output`, `Browser` or `Interactivity`. Prompting, confirming and offering are stages around a use case, in the command.
- **One layer per invocation, built once**, and one scope: what a stage acquires is released before the process exits.
- **A command reaches an API through its family's package**, never by importing a generated client, `@effect/platform` or `@bunny.net/effect-kit/api`. For `bunny scripts` that package is `@bunny.net/scripting`, and `commands/scripts/family.ts` holds the family: its layer, the error-table entries its commands share, and the two failures that belong to the CLI stage and not to the model (`InvalidScriptId`, `NoScriptsToPick`). A command is defined with `scripts.native` or `scripts.nativeFlow` from it; `commands/scripts/select-script.ts` is the picker and the link offer for those commands, `documents.ts` builds the JSON documents they share, and `interactive.ts`, the picker of the old stack, is gone since the last command that used it moved. `selector-flags.ts` holds the `[id]` and `--link` flags. Pull zones and hostnames are a second context in the same package, behind its own entry point, `@bunny.net/scripting/pullzone`; the family's layer merges the two, and a command joins them.
- **Effect `Schema` is the contract inside the Effect packages**: a family's package decodes what it reads (a manifest, a flag that becomes an identifier) and describes its values with `Schema`, where the tools layer uses Zod. The `--output json` document is built by the command's `json` from domain values, so its shape is the command's and is pinned by the snapshots, not derived from an API model.
- **`documentKeys` sets how the keys of a family's JSON documents are written.** A family may set `documentKeys: "pascal"` on `effectCommands`: the bridge then prints every key of its documents with a capital first letter. `bunny scripts` sets it, on the owner's ruling of 2026-11-27, made so that the commands that used to print the API's PascalCase body and the ones that printed the CLI's camelCase documents read alike. Its `json` functions build camelCase objects, and a document must not use data as a key, since the key would be rewritten. An error document is not a family's: it keeps `{ "error", "hint", "status", "field", "validationErrors" }` from `reportError`, whatever the family sets (owner, 2026-12-01).

### How a command ends

| Ending                                           | Printed                                                            | Exit |
| ------------------------------------------------ | ------------------------------------------------------------------ | ---- |
| A result                                         | the output, on stdout                                              | 0    |
| A result for which `exitCode` returns 1          | the output, in full, on stdout                                     | 1    |
| A declined confirmation (`prepare` → `Declined`) | `Cancelled.` on stdout                                             | 0    |
| A failure                                        | the error, as below: on stderr, or as the JSON document on stdout  | 1    |
| A defect                                         | the unexpected error, on stderr, or as the JSON document on stdout | 2    |
| An interrupt (Ctrl-C)                            | nothing more                                                       | 130  |

One failure exits 2: `ApiUnreachable`, below.

On Ctrl-C the bridge interrupts the program, waits for its finalizers, and exits 130 itself; a second Ctrl-C exits at once. While a prompt holds the terminal, Ctrl-C is a key, not a signal: the prompt ends unanswered, which is a failure for a pick and a "no" for a confirmation, as on the rest of the CLI.

### Failures and the error table

An expected failure is a `Data.TaggedError` in the error channel, never a thrown `UserError`. What the user sees for it is decided in one place, the error table: an entry per failure tag, giving `message`, and optionally `hint`, `status`, `field`, `validationErrors`, `detail` (a line printed under `--verbose` only) and `unexpected` (present it as an unexpected error, exit 2). An entry with a `status` is printed as an `ApiError` (so the JSON error document carries `status`, and a 401 or 403 gets the credential hint); one without is printed as a `UserError`.

The table is total, and the compiler checks it: a failure tag with no entry does not compile, in `prepare`, `program`, `after`, a flow or the layer; a failure that is not a tagged error, or whose tag is any string, is refused; and a command's own table may hold only the entries the family's lacks. `sharedErrors` holds the entries every family shares: `NotLoggedIn` and `ProfileNotFound`, the kit's API failures, and `LegacyFailure`. A family that keeps a property out of its `--verbose` output though it is no secret (a script's source, for `bunny scripts`) names it once and gives that list to both `edgeLayer(args, { withhold })` and `sharedErrorsFor(withhold)`: the first covers the traced bodies, the second the detail of a failure, and a list given to one alone leaves the other printing it. `PromptUnanswered` is not among them: a command that prompts carries its own entry, since a cancelled pick and an unanswerable gate read differently.

`@bunny.net/effect-kit/api` maps what a generated client fails with to these failures, matched on `_tag`:

| Failure            | When                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `ApiRejected`      | An error status. The message is the API's when the body is one of Bunny's error shapes             |
| `ApiDrift`         | A success the spec does not describe: a body the schema rejects, an undeclared status              |
| `ApiGarbled`       | An answer that is not JSON where JSON was due, on any status                                       |
| `ApiUnreachable`   | No answer. Printed as an unexpected error, exit 2, as a thrown `fetch` failure is on the old stack |
| `ApiInputRejected` | The input does not fit the operation; nothing was sent                                             |

A command on Effect that guards a destructive action calls `requireConfirmable` from `core/effect/confirm.ts` before its gate: with `--force` nothing is asked, and where nobody can answer (the output is JSON, or either end is not a terminal) it fails with `ConfirmationNeedsForce`, which the command words.

A write that ends in `ApiDrift` has usually happened, and the adapters do not leave one there when they can tell: where a write's answer is not read, any 2xx whose body is JSON or absent is taken as done (`doneOnAnySuccess` in the kit's `api` entry; a declared 2xx that can carry a body, the certificate request's 200, is read by its adapter for the same reason), and what stays `ApiDrift` is a 2xx carrying text, which is a proxy's page for a request that may never have arrived. A decode failure quotes the response it failed on and an input failure quotes the request, so **no message, hint or JSON error document is built from a cause**: `describeCause` in the kit builds what `--verbose` prints, from field paths and what the schema expected, never the value found.

### Old code inside a flow

`fromLegacy(() => promise)` runs code still on the old stack: a thrown `UserError` or `ApiError` becomes the failure `LegacyFailure`, presented exactly as that code would have presented it, and anything else stays a defect. It takes a function, not a promise, so the old code starts when the effect runs. `core/effect/legacy-imports.ts` lists every import a command on the bridge (one that imports the edge or the scripting package, or a command file that does) still takes from `commands/scripts/api.ts` or `interactive.ts` (the old helpers of the scripting commands: both are gone and stay guarded names), `@/core/hostnames/`, `@/commands/dns/`, a client factory of `@bunny.net/openapi-client` or `clientOptions`, each with its reason and a `// TODO(effect-migration):` comment above the import. The list only shrinks. The `BunnyDns` service (finding a zone, its two offers, and linking the directory to a zone) is the DNS family's, over the Effect clients. Nothing on the legacy list adds a hostname, issues a certificate or sets force SSL: those go through the pull-zone context.

### The edge's services

| Service         | What it is                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `Prompt`        | `core/terminal/ask.ts`. A gate and an offer are different operations: they decide exit codes   |
| `Output`        | `logger`                                                                                       |
| `Interactivity` | The questions commands ask about the terminal, which differ when one end is piped              |
| `Browser`       | Opens a URL                                                                                    |
| `ApiCredential` | `resolveConfig`, resolved once per run and only when a command asks; the key stays `Redacted`  |
| `HttpClient`    | The kit's transport, with the CLI's user agent and the `--verbose` lines                       |
| `TlsProbe`      | One HTTPS handshake with a hostname: a certificate that verifies, one that does not, no answer |
| `DnsResolver`   | Whether a hostname is seen pointing at a target, from this machine and a public resolver       |

`TlsProbe` and `DnsResolver` are tags only in `core/effect/`; their live implementations wrap the plain functions of `core/hostnames/` and sit beside them (`core/hostnames/live.ts`).

The kit's host services (`ProjectDirectory`, `ProcessRunner`, `Progress`, `EnvFile`) have their live implementations in `core/effect/host/`. `ProjectDirectory` owns every write under `.bunny/`: mode `0o600`, and no write through a symbolic link that leaves the project. `ProcessRunner` starts a child without the CLI's own credentials in its environment. So a file in `commands/scripts/` or in the scripting package does not start a process or open a browser itself: the process guard in the boundary test refuses `Bun.spawn`, `Bun.$`, the process built-ins, the modules named in its `SPAWNING_MODULES` and `openBrowser` of `core/ui.ts` there, excepts no file since `scripts docs` moved, and says in its docblock what it does not see.

### What guards it

`core/effect/boundary.test.ts` reads the imports each file really makes, under whichever spelling (`@/`, relative, or a package name; with or without the file's extension, and through `..` or a doubled slash), and fails when: a command imports a generated client, `@effect/platform`, the kit's `api` entry or a package's `testing` entry; the kit uses `Bun` outside `testing/`, its tests and its contract files, or imports the scripting package, the CLI or `prompts`; the scripting package (`packages/scripting/`) imports the CLI or a prompt library, uses `Bun`, or points a layer outward (`domain/` imports only `effect` and other domain files; `ports/` and `usecases/` import no generated client, no built-in module, no adapter and nothing else of the package outside the three model layers; type-only imports count, since a generated type in a port's signature is what the layers are there to refuse), or lets the pull-zone context (`pullzone/`) and the scripting model import each other, in either direction; a service of the scripting package is declared outside `<module>/ports/`, or has no contract run in memory and over HTTP (a host port, which reaches the machine and not the API, runs its contract in memory and on its real adapter instead, in the test the rule's list names); `core/effect/` imports the scripting package, a client factory of the old stack or `clientOptions`; anything in the kit or the edge reveals a redacted value outside a test; a file of the scripting package or of `commands/scripts` reveals one, other than the adapter that sends a script secret; a host service's contract is not run both in memory and live; the `[install]` table of `bunfig.toml` says anything but the release age and the three excluded client packages; or the legacy list and the tree disagree, in either direction. Each rule has planted offenders in the same file. The package rules name scripting, the one family so far; a second family adds its package to the test.

A port has a `<port>.contract.ts` beside it, stating its behaviour once, and every implementation runs it from a `*.contract.test.ts`. For the kit's host services that is two files per port, because the kit cannot import the CLI: the kit runs the contract in memory, and `core/effect/host/` runs the same contract against the live implementation. A port of a family's package has both files in the package, and its contract runs against the in-memory adapter and against the HTTP adapter over the fake API, in memory and on a loopback socket; the boundary test fails when a port of `packages/scripting/` has no contract, or a run that leaves out either one. A port of a package that reaches the machine and not the API (a host port: `TemplateSource`, `ProjectFiles`, `PackageManagers`) has no HTTP adapter: its contract runs in memory beside it and on its real adapter, in the package when the adapter can be run on a temporary directory, and in the CLI when it needs the CLI's own process runner, as `git clone` does. The boundary test holds the list of host ports and where each one's adapter run is. `@bunny.net/effect-kit/testing` has the runner, `effectTest` for `bun test`, the in-memory host services, and `fakeApi(handler)`, which mounts one request handler both in memory and on a loopback socket, behind the real transport.

---

## The Effect root

`src/main.ts` is the entry of every run: an Effect program that reads the globals (`root/globals.ts`), prints the version, the landing or root help, walks the family's tree along the command line and runs the leaf. A run ends there too: Ctrl-C interrupts it (exit 130, a second one exits at once), and a failure is printed by `reportError` (`root/report.ts`), exit 1 for an expected failure and 2 for a bug.

- **Families load when called.** `root/families.ts` lists each top-level command with its description and a lazy `tree`. Nothing reachable from `main.ts` imports `@effect/cli` up front; `root/startup.test.ts` holds that.
- **A family in Public Preview** sets `preview` on its entry: the root prints the notice before the leaf runs, never under `--output json`.
- **Root failures are tagged errors with a table**, as in a family: `UnknownFlags` and `CommandLineRejected` in `root/failures.ts`, worded by `rootErrors`, printed with a `{ error, hint }` document under `--output json`.
- **Completion** is a hidden `bunny __complete` leaf that walks the same trees; `bunny completion [shell]` prints the script that calls it.

## Generated commands

A command that is one API call with no logic of its own is generated, not written. `packages/cli/scripts/generate-catalogue.ts` (`bun run catalogue:generate`) reads the Core, Compute, Magic Containers and Database v3 specs and every overlay in `packages/cli/catalogue/overlay/` (one file per family), and writes `packages/cli/src/generated/catalogue/`: one JSON slice per family, an `index.ts` the root reads at startup, and `operations.ts`, which calls each operation on its API's Effect 3 client (`catalogue/clients.ts`, built once per run), so a method the client renames fails `tsc`. Never edit the generated files; `src/catalogue/catalogue.test.ts` fails when they are stale.

- **The overlay is the only hand-written part.** It names operations (`groups` for a tag generated whole, `commands` for one operation, mounted into the family that owns its first word, `calls` for one a hand-written command calls through `call()`), hides some (`hidden`), sets default fields per model (`views`) and keeps secrets out of them (`secretFields`, left out of `--full` too). `dx` is the human side of each command: `describe`, `positional`, `aliases`, `ask` (prompted when missing and a person can answer), `pick` (a missing ID chosen from a list command's rows), `confirm`, `spinner`, `success`, `examples`, and for tables `columns`, `labels`, `sort` and `bytes`. The generator fails on any name that does not fit the spec, and on an API field that would take a flag the CLI owns.
- **One runner for all of them.** `src/catalogue/command.ts` turns an entry into a native leaf on the Effect edge, so prompts, confirmations, `--force`, error wording and exit codes are the same as a hand-written family's. Text output is a table or key-value block from the view; `--output json` is the same fields; `--fields`, `--full` and `--dry-run` are on every command that can use them. Destructive commands always confirm.
- **Where a generated command goes.** A tag in `groups` becomes a family of its own, listed after the hand-written ones. An operation in an existing family is mounted as a native leaf of that family (`withCatalogue` in `src/catalogue/families.ts`); a hand-written leaf of the same path wins. A family that outgrows the runner (several calls, local files, a wizard) is written by hand on Effect and its operations leave the overlay.
- **Startup stays lazy.** The root imports only the index; a family's slice and the runner load when one of its commands runs.

## Global flags

Read by the root (`root/globals.ts`) and skipped by every leaf's parser; `root/global-flags.ts` is their help.

| Flag        | Alias | Type      | Default     | Description                                               |
| ----------- | ----- | --------- | ----------- | --------------------------------------------------------- |
| `--profile` | `-p`  | `string`  | `"default"` | Configuration profile to use                              |
| `--verbose` | `-v`  | `boolean` | `false`     | Verbose/debug output                                      |
| `--output`  | `-o`  | `string`  | `"text"`    | Output format: `text`, `json`, `table`, `csv`, `markdown` |
| `--api-key` |       | `string`  |             | API key; takes priority over profile and environment      |

The root prints the landing for a bare `bunny` and the version for `--version`. An unknown command or flag prints the error, a "Did you mean" suggestion (`core/suggest.ts`) and a one-line pointer to `--help`, or the `{ error, hint }` document under `--output json`.

---

## Output, logging, and formatting

`core/format.ts` owns rendering. `OutputFormat` is `"text" | "json" | "table" | "csv" | "markdown"`.

| Function                             | Purpose                                             |
| ------------------------------------ | --------------------------------------------------- |
| `formatTable(headers, rows, format)` | Tabular data for `text`, `table`, `csv`, `markdown` |
| `formatKeyValue(entries, format)`    | Key-value pairs as a 2-column table                 |
| `maskSecret(value)`                  | Masked form, keeps the last 4 characters            |

**Handle `json` first, then delegate:**

```typescript
handler: async ({ output }) => {
  const result = await fetchSomething();
  if (output === "json") {
    logger.log(JSON.stringify(result));
    return;
  }
  logger.log(formatTable(["Name", "Status"], rows, output));
};
```

`text` is a borderless table, `table` is bordered, `csv`/`markdown` are string-built. `json` is never handled by the format functions: each command serializes its own payload.

Use `logger` from `core/logger.ts` for all user-facing output: `info`, `success`, `warn`, `error`, `dim`, `debug(msg, verbose)`.

**NO_COLOR** is respected. `chalk` handles it natively; `cli-table3` needs `style: { head: [], border: [] }` passed explicitly when `chalk.level === 0`, which `format.ts` and the shell's `format.ts` both do.

### Secret masking

Mask every sensitive value (API keys, passwords, S3 secret keys, auth tokens) in default output; reveal only behind an explicit flag such as `--show-secret`. `--output json` masks exactly like the table.

Two deliberate exceptions:

- **Tool-config output** (`--format rclone|aws|s3cmd|env`) always emits full values, because its entire purpose is to be consumed by another tool.
- **A prompt or flag whose whole purpose is handing over credentials** counts as asking (`storage zones create --connection http|ftp|s3`). It prints in full with a "treat like a password" warning; masking there would leave the user with nothing usable.

`storage zones credentials` keeps masking by default because there the credential is the whole command and it may be run casually. Commands that merely happen to hold a zone (list, show, inspect) must never print one; see `toSafeStorageZone`.

**Never print a secret the user did not explicitly ask to see.**

---

## Error handling

- **`UserError`**: expected failure from user input or missing config. Clean message plus optional hint. Exit 1.
- **`ApiError`**: extends `UserError`. Carries `status`, optional `field`, optional `validationErrors[]`. A 401 is rewritten by `reportError()` through `unauthorizedError()`, which names the credential source (flag, env, profile, or none loaded).

The bunny.net APIs return two different error shapes. `authMiddleware()` in `packages/openapi-client/src/middleware.ts` normalizes both into `ApiError` in an `onResponse` handler, so command code never touches raw HTTP errors:

- RFC 7807 (`title`/`detail`, used by Magic Containers) maps to `ApiError(detail || title, status, undefined, errors)`.
- `ApiErrorData` (`Message`/`Field`/`ErrorKey`, used by Core and Compute) maps to `ApiError(Message, status, Field)`.
- An empty body gets a sensible default message per status code.

Under `--output json` the error payload carries all available context (`error`, `status`, `field`, `validationErrors`).

`reportError()` also normalizes every 401 to one message with a hint naming the credential source (flag, env, or profile) and the matching `bunny login` command, and the parser rejects a non-number for any `number` flag or positional before the command runs, so a typo like `--ttl abc` never reaches the API.

A command on Effect does not throw these: its failures are tagged errors, and its family's error table says how each is printed (see "Effect commands"). The table's entries are thrown as `UserError` or `ApiError` at the edge, so what reaches the user, and the JSON error document, have one shape across the CLI. The generated Effect clients do not go through `authMiddleware()`; `@bunny.net/effect-kit/api` reads the same error shapes and gives the same default message per status.

| Exit code | Meaning                                                 |
| --------- | ------------------------------------------------------- |
| 0         | Success                                                 |
| 1         | User error (bad input, missing config, API error)       |
| 2         | Unexpected/internal error                               |
| 130       | Interrupted with Ctrl-C (commands on the Effect bridge) |

---

## Configuration & authentication

### Config file

A single JSON file holding profiles, matching the Go CLI format for backward compatibility. Schema in `packages/cli/src/config/schema.ts` (Zod). Resolution order, first match wins:

1. `$XDG_CONFIG_HOME/bunnynet.json`
2. `~/.config/bunnynet.json`
3. `~/.bunnynet.json`
4. `/etc/bunnynet.json`

Writes go to the first existing candidate, else the first candidate overall. Files are written `0o660`.

### Resolution precedence

`resolveConfig(profile, apiKeyOverride?, verbose?)`, highest wins:

1. `--api-key` flag
2. `BUNNYNET_API_KEY` / `BUNNYNET_API_URL`
3. Config file profile matched by `--profile`
4. Defaults (`https://api.bunny.net`, empty key)

If `--api-key` or `BUNNYNET_API_KEY` is set the config file is ignored entirely and the profile field becomes `""`. A named profile that does not exist throws; `"default"` does not.

**Always pass `profile` and `apiKey`, and pass `verbose`** so credential-source debug lines respect the flag.

### Environment variables

| Variable                 | Purpose                                 |
| ------------------------ | --------------------------------------- |
| `BUNNYNET_API_KEY`       | API key; overrides any profile key      |
| `BUNNYNET_API_URL`       | API base URL                            |
| `BUNNYNET_DASHBOARD_URL` | Dashboard URL for the browser auth flow |
| `NO_COLOR`               | Disable colored output                  |

### Login

`bunny login` runs a loopback browser flow: random 16-byte hex state token for CSRF, `Bun.serve({ port: 0 })` callback server, dashboard auth URL, browser opened via `Bun.spawn()` with the URL also printed as a fallback, 5-minute timeout, state validated on callback, key verified against `/user`, embedded HTML success page served back.

A 401 on verification throws `UserError` and leaves the profile untouched. Any other verification failure is treated as unverified and the key is still saved.

**Headless handling matters more than the happy path.** The loopback flow needs a browser the user can actually see, which rules out SSH, containers, and CI. `detectHeadless()` in `core/headless.ts` returns the first matching `HeadlessReason` (`ssh`, `ci`, `container`, `no-display`, `unsupported-platform`) or `null`. SSH is checked first because it is the likeliest explanation when several match.

| Situation           | Behaviour                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--api-key` passed  | Skips detection; verifies and saves                                                                                                                                |
| Browser plausible   | Opens the browser                                                                                                                                                  |
| Headless with a TTY | Warns with the reason, offers a masked key paste or prints the login URL plus the matching `ssh -L` forward (the callback port is random and bound to `127.0.0.1`) |
| Headless, no TTY    | Throws `UserError` pointing at `--api-key`, rather than waiting 5 minutes for a browser that will never open                                                       |

`detectHeadless()` takes `env`, `platform`, and the container-marker probe as injectable parameters, so the branches stay unit-testable even when the suite itself runs in a container.

---

## Prompts & interactivity

A command prompts through the Effect `Prompt` service and shows progress through `Progress`; nothing imports a prompt or spinner library. Underneath, `core/terminal/ask.ts` is the one seam: it draws prompts with `@effect/cli`'s Prompt module on stderr (loaded only when a prompt opens), and `core/terminal/spinner.ts` is the spinner.

- **No terminal, no prompt.** When stdin or stdout is not a terminal, or the output is JSON, a question is never drawn: it warns once and the command fails with its "is required" message. Piped prompt answers are deliberately unsupported; flags and `--force` are the automation contract.
- **`Prompt.gate` is a confirmation that blocks**, `Prompt.offer` one where declining is normal ("link this directory?"). Guard a destructive gate with `requireConfirmable` (`core/effect/confirm.ts`) so an unattended run fails with the `--force` hint instead of waiting.
- **Tests answer through `answerWith`** (`core/terminal/ask.ts`); the snapshot harness and the `Prompt` contract use it.

---

## Agent & scripting compatibility

The CLI must be fully usable by agents, scripts, and pipelines.

- **Prompt for what can be asked for.** A required value the user could type or pick in a prompt (a name, an ID, a local file, a URL) is an optional positional (`[file]`, not `<file>`), asked for interactively and rejected with a usage hint otherwise. A bare `<arg>` lets yargs fail with "Not enough non-option arguments" before the handler can prompt. `localFileArg()` in `core/file-arg.ts` handles local file paths.
- **Every prompt has a flag equivalent.** Confirmations get `--force`; text and password input get a named flag. If a required value is missing and no flag supplied it, **error immediately rather than blocking on stdin**.
- **Under `--output json`**: valid JSON on stdout, one object or array per command. Errors are JSON too (`{ "error": ..., "hint": ... }`), printed by `reportError()`, for every family: a family's `documentKeys` reaches its documents, never its errors. No spinners, no colors, no tables, no blank lines. Exit codes still apply.
- **Prompts are suppressed entirely under `--output json`**, so flags become the only way to opt into follow-up behaviour. Commands with interactive follow-ups expose paired flags (`--link`/`--no-link`, `--token`/`--no-token`, `--save-env`/`--no-save-env`) and report what happened in the JSON payload.

### Agent skill installer

`bunny skills install` writes the shipped `skills/bunny-cli/` skill into the user's environment so coding agents discover the CLI at all. The generic machinery is in `core/agent-skill.ts` so future per-resource skills can reuse it.

- **Project install (default)**: upserts a marked block (`<!-- bunny-cli:start/end -->`) into the project's `AGENTS.md`, and writes the full skill to `.agents/skills/bunny-cli/`, adding `.claude/skills/bunny-cli/` when the project uses Claude Code. Markers are per-skill so several blocks coexist; a malformed block (missing, reversed, or duplicated marker) errors instead of guessing.
- **Global install (`--global`)**: writes to `~/.agents/skills/bunny-cli/` (the cross-tool Agent Skills directory) and `~/.claude/skills/bunny-cli/`. Nothing project-local is touched.
- **Installing into the home directory is refused.** Per-user config dirs would otherwise read as project markers and apply to every directory you work in. The filesystem root is refused for the same reason. Removal is still allowed there so a stray `AGENTS.md` can be cleaned up, but it strips only the marked block.
- **Symlink escapes are refused**, so a checkout cannot plant links that make the installer overwrite unrelated files. Symlinks resolving inside the project are followed.
- **`SKILL.md` is a completion sentinel**: boundary-checked, removed first and written last per root, and the installed check requires every global root. Partial installs and failed refreshes therefore re-offer.
- **Single source of truth**: `commands/skills/content.ts` embeds `skills/bunny-cli/**` at bundle time via Bun text imports, so the installed skill is always the shipped one. `content.test.ts` fails if `SKILL.md` routes to a reference that is not embedded.
- **Experimental namespaces stay out** of the skill and the AGENTS.md section (`apps`, `registry`); add them back when they graduate to the visible families in `root/families.ts`.
- **Onboarding nudges**: `bunny login` makes a one-time interactive offer (`--install-skill` / `--no-install-skill` decide it without prompting). Users who authenticate another way get a one-time passive stderr hint instead. Both share one marker file in the XDG cache dir, so users see at most one. The marker is written on a decline or a successful install only, so an interrupted prompt re-offers.

---

## Local context: `.bunny/` manifests and `bunny.jsonc`

Two different things with strict roles.

| Concern   | `.bunny/<resource>.json`                    | `bunny.jsonc`                                    |
| --------- | ------------------------------------------- | ------------------------------------------------ |
| Purpose   | Link this directory to a remote resource ID | Declared config: app, sites, containers, regions |
| Author    | Machine (written by `link`)                 | Human, plus machine (`init`, `pull`)             |
| Committed | No (gitignored)                             | Yes                                              |
| Shared    | No (per-developer)                          | Yes (team-wide)                                  |

### Manifests

`core/manifest.ts` owns the generic helpers (`loadManifest`, `saveManifest`, `removeManifest`, `resolveManifestId`). `findRoot()` walks up the tree, so commands work from subdirectories. Each resource owns its filename and interface in its own `constants.ts` (`APP_MANIFEST`, `DNS_MANIFEST`, `STORAGE_MANIFEST`, and so on).

**Before building anything manifest-shaped, check `core/manifest.ts` first.** The generic layer already exists.

Standard resolution order: explicit positional or flag, then the manifest file, then a `UserError` hinting at the `link` command. Interactive commands may insert a picker before the error; the picker must be skipped, with an error, under `--output json` or no TTY.

Databases add two steps. `resolveDbId()` returns `{ id, source }` where `source` is `"argument" | "manifest" | "env" | "prompt"`, resolving through: explicit argument, `.bunny/database.json`, `BUNNY_DATABASE_URL` in a `.env` found by walking up (matched against the database list by exact URL, not by parsing the ULID out of the subdomain), then an interactive picker. Deleting a database silently drops a manifest pointing at it, since that is unambiguously stale.

### `bunny.jsonc`

Supports `$schema` for editor autocompletion, pointing at the JSON Schema generated by `@bunny.net/config`.

```jsonc
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "app": {
    "name": "my-app",
    "regions": ["sfo"],
    "containers": { "web": { "image": "nginx:latest" } },
  },
}
```

`core/bunny-config.ts` owns discovery and raw reads (`findConfigRoot`, `configPath`, `configExists`, `readBunnyConfig`), shared by the apps and sites flows. The apps `config.ts` layers validation and resolution (`resolveAppId`, `resolveContainerId`, `resolveContainerRegistry`); the sites `loadSiteConfig` validates only the `sites` block, so a sites-only file needs neither `version` nor an `app` block. The apps flow does require `version` and errors with a hint to run `apps pull`. There is no migration runner yet; the first breaking shape change ships one alongside its transform.

**Every writer must edit surgically.** A new file is serialized fresh with `$schema` and `version` first, but an existing file goes through `syncJsonc()` in `core/jsonc.ts` so comments, key order, and sibling blocks survive.

### Apps persistence model

Three layers, strict roles:

- **`bunny.jsonc`**: committable deploy _intent_. Names, container shapes, scaling, regions. No account-scoped identities, no per-deploy artifacts.
- **`.bunny/app.json`**: per-user _identity_ state. App ID, container-template IDs, account-scoped registry IDs, the profile the link was made under.
- **MC API**: source of truth for _deployed state_, the running image digest and live config.

The live app always wins. On an existing app, `deploy` only PATCHes each container's image fields (`/apps/{appId}/containers/{containerId}`) and POSTs containers the app lacks; it never sends the whole app, so a missing or stale `bunny.jsonc` can't overwrite settings. Nothing applies `bunny.jsonc` settings to an existing app (there is no `push`): each setting has its own command that calls that setting's endpoint (`scale` -> `PUT /autoscaling`, `regions set` -> `PUT /region-settings`, `endpoints`, `volumes`, `env`), so no command sends the whole app and nothing reconciles a file against the server. `pull` only writes the file. The one exception is a new volume: the API has no create-volume route and matches the app's `volumes` list by name, deleting any name left out with its data, so deploy re-reads the app and PATCHes only `volumes`, carrying every live name and size exactly as read plus the new ones. Env is server-only after creation: `deploy` and `pull` never send or write a running container's env, the `env` block (with `.env` pointers) only seeds new apps and containers, and `bunny apps env` is the only writer. A linked directory deploys without `bunny.jsonc`, and no command creates one except `init`, `pull` and the first-run walkthrough.

`saveConfig` calls `stripTransientFields` before writing, removing `app.id`, per-container `registry`, and any `image` on a container that has `dockerfile` set. Pre-built `image:` refs are preserved, because they are universally resolvable upstream identifiers rather than account-scoped build artifacts. In-memory mutation during a deploy is still required so the conversion functions can read the ref within the run; it just never reaches disk.

`resolveAppId` and `resolveContainerRegistry` read the manifest first and fall back to legacy `bunny.jsonc` fields with a one-time deprecation warning, so the next save migrates old configs naturally.

---

## API clients

`openapi-fetch` with types generated by `openapi-typescript` from committed specs in `packages/openapi-client/specs/`. Generated `.d.ts` land in `src/generated/` and are gitignored.

| Client           | Factory                      | Base URL                               | Auth                   |
| ---------------- | ---------------------------- | -------------------------------------- | ---------------------- |
| Core             | `createCoreClient()`         | `https://api.bunny.net`                | Account `AccessKey`    |
| Compute          | `createComputeClient()`      | `https://api.bunny.net`                | Account `AccessKey`    |
| Database         | `createDbClient()`           | `https://api.bunny.net/database`       | Account `AccessKey`    |
| Magic Containers | `createMcClient()`           | `https://api.bunny.net/mc`             | Account `AccessKey`    |
| Origin Errors    | `createOriginErrorsClient()` | `https://cdn-origin-logging.bunny.net` | Account `AccessKey`    |
| Shield           | `createShieldClient()`       | `https://api.bunny.net`                | Account `AccessKey`    |
| Storage          | `createStorageClient()`      | `https://storage.bunnycdn.com`         | Storage Zone password  |
| Stream           | `createStreamClient()`       | `https://video.bunnycdn.com`           | Stream Library API key |

All factories take a `ClientOptions` (`apiKey`, `baseUrl?`, `verbose?`, `userAgent?`, `onDebug?`) and inject headers via the shared `authMiddleware()`.

**In command handlers, build it with `clientOptions(config, verbose)`** from `core/client-options.ts`, which supplies the CLI version as `userAgent` and `logger.debug` as `onDebug`:

```typescript
import { createCoreClient } from "@bunny.net/openapi-client";

handler: async ({ profile, apiKey, verbose }) => {
  const config = resolveConfig(profile, apiKey, verbose);
  const api = createCoreClient(clientOptions(config, verbose));
  const { data, error } = await api.GET("/pullzone/{id}", { params: { path: { id: 12345 } } });
};
```

**Import from `@bunny.net/openapi-client`, never relative paths.** Import generated types from the per-API entrypoints (`@bunny.net/openapi-client/core`); the older `generated/<spec>.d.ts` paths still work.

### Effect clients

A family on Effect uses the generated Effect 3 clients (`@bunny.net/api-client-effect-*`) instead of the factories above. The two stacks coexist until every family has moved; a command file uses one or the other, and a piece left on the old one inside an Effect command is on the legacy list.

- **Build a client with `apiClient(Tag, access)`** from `@bunny.net/effect-kit/api`, in the family's adapter layer. `access` yields the credential and the base URL together; for the account key it is `accountAccess(BUNNY_API_URL)` from `core/effect/credential.ts`. Nothing is built on a client's `Default` layer, which would send a test's request to the real host, or on `BunnyCredentials.fromEnv()`, which ignores `--api-key` and the profile.
- **Each client gets its own credential.** Every generated client reads the same `BunnyCredentials` tag, so one credentials layer under two clients would send the account key to a host whose credential is something else (Storage takes a zone password).
- **Map failures with `withApiFailures`** at the adapter, and to a domain error where a use case reacts to the refusal.
- **Read an answer into the model with `readAnswer(schema, operation, status)`**: the specs mark most fields optional, so an adapter states with its own schema what its model cannot do without, and an answer that lacks it is `ApiDrift`, described by field and never by value.
- **Transport is the CLI's one `HttpClient` layer**: the user agent and the `--verbose` lines live there. A header set per call, or a second client built in a command, is wrong.

### Type conventions

In a family's model on Effect, the vocabulary is the other way round on purpose: the domain defines its own types, a generated type appears only in an adapter, and the adapter maps between them. The one other place is the package's fake of the API under `testing/`, which stands on the wire's side: it types its answers by the generated schemas so that a client upgrade that changes one fails a test. The rule below is for command code on the `openapi-fetch` clients.

Prefer generated schema types over inline primitives:

```typescript
type Database = Pick<components["schemas"]["Database2"], "id" | "name" | "url">;
```

Fall back to `string`/`number`/`any` only when no generated type exists.

### Undocumented endpoints

Some endpoints are missing from the public specs. Type them manually in a `CustomPaths` type intersected with the generated `paths`. Type only the fields you actually use, and delete the entry once the endpoint reaches the spec.

Generation is lossy in places. `src/dns.ts` holds hand-authored corrections (for example `DnsDiscoveredRecord`, which adds the `Flags`/`Tag` a scan returns but generation drops). That file is the pattern for enriching generated types.

### Adding a new API

1. Add the spec JSON to `packages/openapi-client/specs/`.
2. Add an entry to `redocly.yaml`.
3. Run `bun run openapi:generate`.
4. Add a client factory in `src/` and export it from `src/index.ts`.
5. Add a per-API entrypoint module and a matching `./<api>` entry in the package `exports` map.

Spec source URLs are listed at https://bunny.net/docs/openapi. `scripts/update-specs.ts` is the authority for which ones this repo pulls; do not duplicate that list.

---

## Database stack

Everything database-related goes through `@bunny.net/database-client`. `db shell`, `db studio`, and `db migrations` all sit on top of it. Read the package READMEs for the APIs; what follows is the reasoning you cannot recover from them.

**Server-side only.** An auth token is a bearer credential for the whole database and the client sends raw SQL. Never describe it as browser-compatible even though `fetch`-only code would technically run there, and note that a read-only token does not fix it. The correct pattern is an Edge Script, or `database-rest` behind an auth check, holding the token and exposing only intended queries.

**Positional rows exist for a reason.** `runRaw()`/`batchRaw()` and the shell's rendering keep rows positional because object rows collapse duplicate column names.

### Credential resolution

`resolveCredentials()` in `commands/db/credentials.ts` is shared by shell, studio, and migrations apply. The invariant: **a credential the user did not pass on this command line is never sent to a target they did.**

- An explicit database ID skips `.env` entirely, since `.env` may describe a different database.
- A generated token only goes to a URL whose endpoint matches that database's canonical URL. The endpoint check runs _before_ the token is created, so nothing is created for an endpoint we would refuse.
- The `.env` token is reused for an explicit `--url` only on the same endpoint as the `.env` URL. Endpoint identity is hostname plus normalized TLS port, allowing equivalent `libsql:`, `https:`, and `wss:` schemes. Comparing against `.env` rather than the API keeps the fully-offline case network-free.
- Every URL must be encrypted, including one paired with an explicit `--token`. `libsql://host:port?tls=0` is rejected. The scheme check runs before any lookup or prompt, so an unusable URL fails immediately rather than after a database prompt. There is no plaintext local-database exception.

### Other database rules

- **Never leak error text through the REST surface.** `createRestHandler()` returns `{ message: "Internal error", code: "INTERNAL_ERROR" }` with a 500 and hands the real error to the optional `onError` hook, because a raw SQLite error would leak table names, column names, and file paths. `db studio` wires `onError` to its own logger, which is why failures print in the launching terminal rather than the browser.
- **Every CLI connection identifies itself** via `databaseUserAgent(command)` (`bunny-cli/<version> (db shell)` and so on). The CLI compiles the shell and studio from source into its binary, so those packages' own versions say nothing about the traffic. Standalone `bsql` keeps `bunny-database-shell/<version>`.
- **Full-scan dot-commands** (`.count`, `.size`, `.dump`) require confirmation via `confirmReadQuota()`, since reads count against the quota.
- **`db create` validates the name client-side** against `DB_NAME_MAX_LENGTH` (16) before any API call: longer names make the backend 500 instead of returning a validation error.

### Migrations

Plain `.sql` files the developer writes or generates. The CLI runs them in order, once each, and records what it ran. **There is no rollback**: SQLite cannot reverse most DDL, so the fix for a bad migration is another migration.

- Files live in `migrations/` by default, named `NNNN_<slug>.sql`. The **relative path is the migration's identity** and its zero-padded numeric prefix is the order. Nothing local tracks migrations: no journal, no manifest.
- Applied migrations are recorded in `__bunny_migrations`. The `__` prefix means `DEFAULT_EXCLUDE_PATTERNS` already hides it from studio and REST.
- All file and state logic sits in `migrations/engine.ts` so commands stay thin and the logic is testable against in-memory SQLite with no network.
- `checksum()` normalizes CRLF and trims edges, so reformatting line endings is not reported as a change.
- `migrationStatements()` parses **every** pending file before the first database write, so a malformed later file cannot produce a partial run.
- `applyMigration()` runs statements plus the tracking-row insert through one `batch()`, so a migration either lands and is recorded or neither.
- `readApplied()` checks `sqlite_master` rather than creating the tracking table, so `list` and `--dry-run` never write. Nothing is written before confirmation, including the tracking table, so a preview against read-only credentials still lists pending files.
- `batch(..., { foreignKeys: false })` brackets `BEGIN`/`COMMIT` from outside. **The client owns the pragma, not the ORM.** ORM-emitted `PRAGMA foreign_keys=OFF/ON` lands inside the transaction where SQLite ignores it; table rebuilds and `ALTER TABLE` need enforcement genuinely off.
- `resolveMigrationsDir()` falls back to `drizzle/` when `migrations/` is absent, but `resolveCreateMigrationsDir()` deliberately does not, so `create` never writes an unjournaled file into an ORM-owned directory.
- **One runner owns a history.** Bunny records relative paths in its own table and never reads or updates another tool's journal. Users should run their ORM's migrator directly rather than alternating runners over the same files.
- `apply` refuses to extend modified, missing, or out-of-order histories unless `--allow-drift`. It confirms when a TTY is attached and skips the prompt under `--force` or any non-interactive run.
- Output shows a **credential-free target** (`database-id (host)`); JSON includes `{ database_id, host }` and never the token, path, query, or user info.

---

## Pull-zone settings: the "Hybrid D" shape

Scripts, apps, and sites are each backed by a pull zone, which has a large settings surface (hostnames, caching, edge rules, origin, security, purge, CORS, optimizer, logging). To keep each owner's help legible:

- **Flatten only first-class groups** into the owner, picked by user mental model, kept to one or two. `domains` is the flattened group: a custom domain is "my site's address", not a CDN setting.
- **Group the long tail** under a `pullzone` sub-namespace inside the owner, so the owner's help gains one line rather than ten. Curate per owner and omit settings that do not apply (a script _is_ its pull zone's origin, so no origin-URL command under `scripts`).
- **A root `bunny pullzone`** (planned) is the canonical full surface for zones not backing anything, targeted by `--id`.
- **The custom-domain flow is shared, not each `domains` group.** `core/hostnames/flow.ts` holds the DNS wait, the certificate attempts and the Bunny DNS offer on the Effect terminal services; each owner's `domains` commands resolve their own pull zone and call it. The live `BunnyDns` service is the DNS family's (`commands/dns/bunny-dns.ts`), provided by each family's layer with `hostnameServicesLayer` from `core/hostnames/live.ts`.
- Canonical term is `pullzone` (matching the dashboard and API); `pz` is a hidden alias.

---

## Platform traps

Hard-won, not inferable from the code, and expensive to rediscover.

- **Magic Containers requires `linux/amd64`.** Builds must pass `--platform linux/amd64`; an arm64 image (the default on Apple Silicon) breaks the pull.
- **At the edge, `ctx.request.url` is origin-facing** (`http://<edge-ip>:9000/...`), not the requested host. The client hostname must come from the `CDN-Host`/`Host` headers. Hostname routing on `url.hostname` never fires.
- **Sites must use the edge rule `OriginStorage` action for deploy routing.** Its parameters are storage-zone ID, storage-zone name, and the origin path prefix (`/deploys/<id>/`). A `Change Origin URL` self-hop leaks that internal prefix into root-relative HTML links; pointing it at the Storage API instead loses linked-origin index handling and its injected `AccessKey` is not reliable at the edge. `OriginStorage` changes only the origin path, so the client URL stays clean while Storage authentication and `index.html` handling remain native. `BlockRequest` runs pre-cache, so it applies to cache hits too.
- **The pull zone delivery layer rewrites `Cache-Control`** from the zone's cache settings; origin- or script-set values reach browsers only when both `CacheControlMaxAgeOverride` and `CacheControlPublicMaxAgeOverride` are `-1`, and a `no-cache` the CDN respects also stops it storing the object. Sites sidesteps this with a zone-level override plus per-extension browser-cache rules.
- **A storage-origin edge rule always beats an Override Origin URL rule matching the same request**, regardless of creation order or `OrderIndex` (verified live). Routing a path around a site therefore means excluding it from the rewrite rule's match-none trigger, so `ensureSiteRules` carries extra patterns on that trigger through every publish; everything else in the site's rules is rebuilt in full.
- **Sites edge rules are identified by their `Description` strings** (constants in `sites/constants.ts`); upserts key on them, so treat them as frozen.
- **An unchanged, already-live `sites deploy` still converges and purges the site's edge rules.** It is the repair/upgrade path for existing sites, so do not return from the no-op branch before `promoteDeploy()`.
- **The `/storagezone/regions` endpoint is not reliable.** The region catalog is hand-maintained in the storage constants. The available set is a function of both tier and S3 support: Edge (SSD) zones can only be primaried in DE and the create API silently rewrites any other region rather than erroring, so reject a conflicting `--region` client-side.
- **Storage zone tier and S3 support are create-time only.** The update API takes neither.
- **Storage replication is irreversible.** There is no API to remove a replication region, so `update` models replication as additive: it offers only new regions, warns on omissions, and confirms before adding.
- **Wildcard hostnames can shadow deeper names** at the edge. `reportIssued()` TLS-probes the hostname (retrying once) and warns instead of printing "Live at" when the edge answers with a bad certificate.
- **SSL cannot be pre-issued.** Certificate validation resolves through DNS pointing at bunny, so there is no useful preemptive or background issuance; the flow already issues as soon as it can.
- **`loadFreeCertificate` can return 200 without issuing.** `enableSsl()` verifies `HasCertificate` landed on the exact hostname afterwards, and skips Force SSL when it did not.
- **Trust live DNS over bunny's `NameserversDetected` flag**, which defaults true on a fresh zone. `checkDelegation()` reads the parent zone's NS referral with a raw UDP query of the registry rather than the recursive answer a child host could spoof.
- **Never add or repoint a DNS record without a prompt.** Detection is silent; only a genuine no-op skips the confirmation.
- **Never remove or overwrite `.env` values without asking**, even when they look stale.
- **Bulk record writes are per-record and resilient.** `writeRecords` collects `{ applied, failures }` so one bad record cannot strand the batch, and partial failures are reported.

---

## Build & distribution

```bash
bun build packages/cli/src/index.ts --compile --outfile bunny
bun build packages/cli/src/index.ts --compile --target=bun-linux-x64 --outfile bunny-linux-x64
```

Produces a single native executable with the runtime, dependencies, and source inside. Cross-targets: `bun-linux-x64`, `bun-linux-arm64`, `bun-darwin-x64`, `bun-darwin-arm64`, `bun-windows-x64`.

Three distribution channels:

1. **Shell installer** (`install.sh` at the repo root): downloads the prebuilt binary into `~/.bunny/bin`, honours `BUNNY_INSTALL_DIR`, and resolves `latest` to a tag once through the github.com `releases/latest` redirect (not the rate-limited API), so the binary and `SHA256SUMS` always come from the same release. It verifies the binary against the release's `SHA256SUMS`; a mismatch is fatal, but a missing file only warns, because the script deploys on merge (before the next release exists) and pinned older versions predate checksums. On macOS it re-signs ad hoc only when `codesign --verify` fails, so the invalid signatures on old releases still run while a valid signature is never overwritten.
2. **npm**, via the platform-specific binary package pattern. `@bunny.net/cli` ships a JS shim that delegates to the right platform package. Platform packages are versioned in lockstep through the `fixed` array in `.changeset/config.json`.
3. **GitHub Releases**, with binaries, a `SHA256SUMS` file, and a build provenance attestation over those checksums, attached by `.github/workflows/release.yml`.

On macOS, `bun build --compile` leaves an invalid signature: ad-hoc on arm64, and the Bun runtime's own Developer ID on cross-compiled x64. The release workflow replaces it with an ad-hoc signature (`net.bunny.cli` / `net.bunny.database-shell`) before upload, so npm and release binaries carry a valid signature. Developer ID signing and notarization are not set up yet; when they are, the signature must be applied after compile, which is where the ad-hoc step lives now.

### Publishing libraries

The published libraries (`openapi-client`, `sandbox`, `database-client`, `framework-detector`, and the database packages) share one pattern: `exports`/`main`/`types` point at `dist/`, while **in-repo tooling resolves them from source** through the root `tsconfig.json` `paths` mapping. `bun run`, `bun build --compile`, `bun test`, and `tsc` all honour `paths` over the package `exports`, so the dev loop needs no prebuild step and only publishing needs `dist/`. Published consumers never see the repo tsconfig and fall back to `exports`.

Per-package deviations, each with a reason:

- **`openapi-client`** regenerates its gitignored types first, then runs `scripts/build.ts`, which drives the TypeScript compiler API and copies the generated `.d.ts` into `dist/generated/` (tsc never emits its own inputs). `rewriteRelativeImportExtensions` fixes specifiers in emitted **JS**; TypeScript has no declaration-emit equivalent, so an `afterDeclarations` transformer rewrites them in the emitted **`.d.ts`** on the AST.
- **`sandbox`** depends on `openapi-client` with `workspace:*`, so its release job uses `bun publish`, which rewrites that spec to the local version in the tarball. `npm publish` would ship the unresolvable `workspace:*` verbatim. Its `tsconfig.build.json` overrides `paths` to `{}` so openapi-client resolves via `dist/` instead of source, which would otherwise violate `rootDir`; the job therefore builds openapi-client first.
- **`stream-import` and the `stream-import-<source>` adapters** follow the `sandbox` pattern: the engine takes `workspace:*` on `openapi-client` and each adapter takes `workspace:^` on the engine, `paths: {}` in `tsconfig.build.json`, dependencies built first, `bun publish`. The engine never imports an adapter; `packages/cli/src/tools/stream/import/sources.ts` is the only registry (commands reach the adapters through `@/tools/stream/index.ts`, not directly), so a host that drives the engine itself can bring its own adapter without loading the others (the S3 adapter alone carries the AWS SDK).
- **`database-client`** is the simplest case: zero dependencies, so `npm publish` works, and no declaration transformer. `tsconfig.build.json` sets `include: ["src"]` to keep `examples/` out of the program. Because the program is scoped to `src`, the package cannot import its own `package.json`, which is why its default `User-Agent` is versionless.
- **`framework-detector`** follows `database-client`: zero dependencies, `npm publish`, `include: ["src"]`. It is pure (no disk or network) so the dashboard and the Sites control plane can run it in a browser or an Edge Script; the CLI's `sites/ci/frameworks.ts` builds its `ProjectSnapshot` from disk.

Publish jobs for independently versioned packages are gated on a version bump detected via `npm view`. Only the CLI and its platform packages are in a `fixed` group.

**Note:** `database-shell` currently ships only `bin/` while exporting `src/index.ts`, so its library API is broken for npm consumers. Fixing it needs a `dist` build, not a `files` tweak.

### Release workflow

1. Create changesets on feature branches (`bun run changeset`). **One changeset per branch**: rewrite the existing headline rather than adding a second.
2. Merge to `main`; the changesets action opens or updates a Release PR.
3. Merge the Release PR to bump versions.
4. The release workflow builds all platforms, publishes platform packages then the CLI, and creates the GitHub release.

CI runs `bun run typecheck`, the scripting scope check (`scripts/check-scripting-scope.ts`) and `bun test` on every PR.

---

## Adding a new command

1. **One API call, no logic of its own:** name the operation in the family's `catalogue/overlay/<family>.ts` (`commands`), give it a `dx`, and run `bun run catalogue:generate`. Done.
2. **Anything else:** a file in the family's directory defining the command with the family's `native()` or `nativeFlow()`, exported as a leaf with `toLeaf(command, specs)`, and an entry in the family's `family.ts`. API work is `call("<id>", input)` with the operation named under `calls` in the overlay.
3. **Add a flag for every prompt** so the command is fully scriptable, and guard destructive confirmations with `requireConfirmable`.
4. **Every command returning data supports `--output json`**: the command's `json` builds the document.
5. **An expected failure is a tagged error** with an entry in the family's error table.
6. A new top-level command is an entry in `packages/cli/src/root/families.ts`.
7. Update `packages/cli/README.md`. Update this file only if you changed a **rule**, not a command.
8. Regenerate the help snapshots: `UPDATE_SNAPSHOTS=1 bun test packages/cli/test/snapshots/snapshots.test.ts`, then read the diff before committing. For a command under `bunny scripts`, add scenarios too: `packages/cli/test/snapshots/README.md` says how.

---

## Where else to look

| Question                            | File                                              |
| ----------------------------------- | ------------------------------------------------- |
| What does a command do?             | `packages/cli/README.md`, or `bunny <cmd> --help` |
| What is a package's API?            | that package's `README.md`                        |
| Apps (experimental)                 | `packages/cli/src/commands/apps/APPS.md`          |
| Repo scripts, changesets, local dev | root `README.md`                                  |
| Which specs do we pull?             | `packages/openapi-client/scripts/update-specs.ts` |
| What files exist?                   | `ls`, not a checked-in tree                       |

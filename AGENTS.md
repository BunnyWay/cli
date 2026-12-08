# AGENTS.md: bunny.net CLI

Architecture and conventions for the bunny.net CLI monorepo. This file covers **how to work on this codebase**: the rules, the layering, and the decisions you cannot infer by reading the source.

It deliberately does **not** document what each command does or list every file. Those rot. For command behaviour read `packages/cli/README.md` (or run `bunny <cmd> --help`); for a package's public API read that package's README; for the file layout run `ls`.

---

## Overview

`bunny` is a CLI for bunny.net services (CDN, DNS, Edge Storage, Edge Scripting, Magic Containers, Sites, Databases). TypeScript on the Bun runtime, command tree built on `yargs`, profile-based auth.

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
- No `ink` or `react`: the stack is `ora` + `prompts` + `chalk`.
- No `commander` or `clipanion`: we use `yargs`.
- No `cosmiconfig`: config resolution is hand-rolled to match the Go CLI's behaviour.
- No `@libsql/client`: `@bunny.net/database-client` is our own and everything database-related goes through it.

---

## Packages

Bun workspace monorepo. Run `ls packages/` for the authoritative list; the platform-specific binary packages (`cli-*`, `database-shell-*`) hold only a `package.json` plus a compiled binary and are published by CI.

| Package                            | Published | Purpose                                                                                                    |
| ---------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| `@bunny.net/cli`                   | yes       | The CLI. Depends on everything below.                                                                      |
| `@bunny.net/openapi-client`        | yes       | Type-safe API client generated from OpenAPI specs. Zero CLI deps.                                          |
| `@bunny.net/database-client`       | yes       | SQL client for Bunny Database. `fetch`-only hrana-over-HTTP. Zero deps.                                    |
| `@bunny.net/database-shell`        | yes       | Standalone SQL shell engine (REPL, dot-commands, formatting, masking). Binary: `bsql`.                     |
| `@bunny.net/sandbox`               | yes       | Sandbox SDK over Magic Containers provisioning plus an SSH/SFTP transport.                                 |
| `@bunny.net/scriptable-dns-types`  | yes       | Ambient declarations for the Scriptable DNS runtime globals. Types only.                                   |
| `@bunny.net/database-rest`         | no        | Mountable REST surface over a database.                                                                    |
| `@bunny.net/database-adapter`      | no        | Introspection and adapter layer shared by studio and REST.                                                 |
| `@bunny.net/database-openapi`      | no        | OpenAPI description of the REST surface.                                                                   |
| `@bunny.net/database-studio`       | no        | Local web UI served by `db studio`.                                                                        |
| `@bunny.net/config`                | no        | Zod schemas, types, and JSON Schema for `bunny.jsonc`.                                                     |
| `@bunny.net/effect-kit`            | no        | Headless foundations for command families on Effect: API failures, clients, host services.                 |
| `@bunny.net/scripting`             | no        | The Edge Scripting model behind `bunny scripts` on Effect, and the pull-zone and storage contexts.         |
| `@bunny.net/storage-client-effect` | no        | A client for the files of one storage zone over `HttpClient`, behind one adapter of the scripting package. |
| `@bunny.net/stream-import`         | yes       | Headless Stream import engine: discovery, dedup, collection mapping, fetch, resumable state.               |
| `@bunny.net/stream-import-<src>`   | yes       | One source adapter per package: vimeo, s3, wistia, mux, cloudflare, jwplayer, brightcove.                  |

Each package's README is the reference for its public API. Do not restate it here.

`packages/` also contains `actions/`, `app-config/`, and `project-config/`: empty, git-ignored leftovers holding only a stale `node_modules`. They are not workspace members and can be deleted.

---

## Layout & layering

```
packages/cli/src/
├── index.ts       # entry point: shebang + cli.parse()
├── cli.ts         # root yargs instance, global flags, command registration
├── core/          # shared internals: factories, logger, format, ui, errors, manifest
├── config/        # profile/config file schema, resolution, paths
├── tools/         # headless API work (defineTool): no prompts, no printing
└── commands/      # one directory per domain
```

- **One command per file.** Each file in `commands/` exports a single command or namespace.
- **Namespaces are directories** with an `index.ts` calling `defineNamespace()`. Leaf commands are `.ts` files calling `defineCommand()`.
- **Top-level commands** (`login`, `logout`, `whoami`, `open`, `docs`, `api`) register directly in `cli.ts`.
- **Import CLI-internal modules with `@/`, not `../`.** The root `tsconfig.json` maps `@/*` to `packages/cli/src/*`; `bun run`, `bun test`, `bun build --compile`, and `tsc` all honour it. Repo-root assets the CLI embeds at bundle time have their own mappings, `@templates/*` and `@skills/*`, so no import climbs out of the package on a `../` chain. Same-directory `./` imports stay relative, and so does the CLI's own `package.json`. The aliases are CLI-only: the published packages emit through `tsc`, which does not rewrite `paths` on emit.
- **`commands/` do not create API clients.** API work goes in `tools/`, or, in a family that has moved to Effect, in the family's package; see "Tools layer" and "Effect commands". `core/tools-boundary.test.ts` ratchets the remaining direct uses down.
- **`core/` never imports from `commands/`.** Layering is one-way. When two domains need the same vocabulary, lift it into `core/` and re-export, do not import upward or duplicate.
- **Keep `core/` mostly flat.** A cohesive reusable feature spanning several files may take a subdirectory (`core/hostnames/`).
- **Error classes live in the SDK.** `UserError` and `ApiError` come from `@bunny.net/openapi-client` because the SDK needs them; `core/errors.ts` re-exports them and adds the CLI-only helpers (`unauthorizedError`, `errorMessage`). Throw `UserError` with a hint rather than adding subclasses. Commands on the Effect bridge do not throw them: see "Effect commands".

---

## Command pattern

### `defineCommand<A>(def)`

```typescript
export const myCommand = defineCommand<{ env: string; dryRun: boolean }>({
  command: "deploy",
  aliases: ["d"],
  describe: "Deploy your project.",
  builder: (yargs) =>
    yargs
      .option("env", { alias: "e", type: "string", default: "production" })
      .option("dry-run", { type: "boolean", default: false }),
  preRun: async (args) => {
    if (!args.env) throw new UserError("--env is required");
  },
  handler: async ({ env, dryRun, profile, verbose, output }) => {},
  postRun: async (args) => {},
});
```

The factory wraps every handler in a try/catch that separates `UserError` (clean message, exit 1) from unexpected errors (stack trace when verbose, exit 2). `preRun` is for validation that should block execution; `postRun` for cleanup.

`hidden: true` keeps a command out of help while it still parses. Used for moved-command stubs such as `sandbox cp`, which errors and points at `sandbox files cp` (without the stub, yargs suggests an unrelated command).

### Verb naming

`create` makes a resource that did not exist before: `db create`, `sites create`, `sandbox create`, `scripts create`, `db tokens create`, `storage zones create`, `dns zone create`.

`add` associates something that already exists with something else, or appends to a collection: `dns record add`, `db regions add`, `apps endpoints add`, `sandbox url add`, `apps registries add` (registering an external registry with the account), `domains add`.

The test is whether the thing exists independently of the command. A storage zone does, so it is created; a hostname on a pull zone does not, so it is added.

The destructive verbs mirror that pairing: `delete` undoes `create`, `remove` undoes `add`. So `storage zones delete` and `dns zone delete` destroy a resource, while `dns record remove`, `db regions remove`, `sandbox url remove`, and `scripts env remove` take an entry out of a collection. `storage files remove` and `skills remove` keep `remove` as the inverse of `upload` and `install`.

Renamed commands keep their shipped spelling as an alias (`add` on the two `create`s, `remove`/`rm` on the two `delete`s, `delete`/`rm` on the two sandbox `remove`s), and `rm` stays available everywhere.

### `defineNamespace(command, describe, subcommands)`

Groups subcommands and enforces `demandCommand(1)`, so a bare namespace shows help. Pass `false` as the second positional for a hidden alias namespace (`pz` for `pullzone`, `hostnames` for `domains`).

---

## Tools layer

`packages/cli/src/tools/` holds the work; `commands/` holds the experience. It was a separate `@bunny.net/tools` package, folded into the CLI because the CLI was its only host; keep the boundary clean so it can be extracted again if an MCP or other tool host ships.

**The rule.** A CLI command is glue: flags in, prompts and confirmations, a call to headless work, rendering out. Command modules must not create API clients or call endpoints directly. `packages/cli/src/core/tools-boundary.test.ts` enforces this with an explicit `PENDING_MIGRATION` allowlist: new direct client use fails the test, and migrating a family removes its entries (the list only shrinks). Host-inherent flows stay in the CLI even at the end state: `auth login` (browser plus loopback callback), docker build/push in `apps deploy`, interactive pickers, and `.env`/`bunny.jsonc` writes.

**Two mechanisms hold the headless work; Effect is where the CLI is going.** This section describes the first: tools, with Zod schemas, on the `openapi-fetch` clients. The commands defined with `defineToolCommand`, and those that call `tool.invoke`, are on it; `PENDING_MIGRATION` lists the command files that still create their own clients. The second is Effect (see "Effect commands" below): typed failures, the generated Effect clients, and a domain model per family in its own package. The whole CLI is meant to move there, one family at a time, and `bunny scripts` is the first: every one of its commands is on Effect since 2026-11-27, and a new command in it is defined on the bridge (`scripts.staged` or `scripts.flow`). The one scripting file left on `PENDING_MIGRATION` is the seam to the old Bunny DNS functions, which goes when the DNS family moves. A family that has not moved keeps what it uses today, and a new command in it uses `defineToolCommand`. No second family has started on Effect; when one does, and which, is the owner's decision.

### `defineTool(def)`

```typescript
export const registriesDelete = defineTool({
  name: "apps.registries.delete", // dotted, lowercase, product area first
  title: "Remove a container registry",
  description: "Remove a container registry. Fails when the registry is still used by an app.",
  schema: z.strictObject({ registry: registryRef }), // object schemas only; `.describe()` every field
  kind: "destructive", // read | write | destructive; drives CLI confirmation + host annotations
  resultSchema: DeletedRegistrySchema, // declarative result shape, not re-validated
  examples: [[{ registry: 1155 }, "Remove a registry"]],
  run: async (ctx, { registry }) => ({ id: registry, deleted: true }), // plain serializable data
});
```

Rules that keep the surfaces honest:

- **Tools never prompt and never print.** No `prompts`, no `logger`, no spinners. Progress is reported with `ctx.progress(message)` and the host decides how to show it.
- **Tools return normalized data, not raw API models.** `toRegistry` maps the API payload to a stable camelCase shape and strips credentials. Each shape is a Zod schema with the type inferred from it; this is the contract every surface sees, and it is what `--output json` prints for converted commands.
- **Input is validated before `run`.** `tool.invoke(ctx, input)` Zod-parses first and rejects with a `UserError` naming the offending field. Results are not validated against `resultSchema`; it is declarative.
- **`kind` is declared, not inferred, and describes remote state only** (bunny.net, or a third-party source). `read` changes nothing remote, `write` creates or updates remote state, `destructive` deletes data or cannot be undone. Local files a tool writes, such as the `stream.import.*` journal, do not change its kind; `localFiles` declares them, so `stream.import.status` stays `read` while refreshing its journal. `defineToolCommand` refuses to run a destructive tool without a confirmation.
- **`sensitive` marks credential-bearing results; `localFiles` marks tools that read or write the host's filesystem** (path inputs, a local journal). Masking and exclusion are the host's call; the tool always returns the real value.
- **`tools/` imports nothing else from the CLI.** No `@/core`, `@/config`, or `@/commands`; only `@/tools/...`, the workspace packages, `zod`, and `node:` builtins (no `Bun.*` globals). That is what keeps it extractable.

`ToolContext` (from `createToolContext`) carries credentials, lazily created memoized API clients (`ctx.clients.core`, `ctx.clients.db`, `ctx.clients.mc`, plus `ctx.clients.streamLibrary(key)` for one library's own Stream key), an optional `AbortSignal`, `ctx.env` (host environment, default `{}`), `ctx.allowAmbientCredentials` (default false), `ctx.userAgent`, and `progress`/`debug` callbacks. Pass `clients` to inject fakes in tests and `env` to pin the environment. The CLI builds it with `toolContext(config, { verbose })` from `core/tool-context.ts`, which defers the "Not logged in." check to first client use and writes debug lines above any live spinner (`aboveSpinners` in `core/ui.ts`). A live client is not serializable, so it is never a tool result; tools-layer helpers such as `openStreamLibrary(ctx, ref)` open one for a tool's own use and are not exported.

- **Third-party credentials never appear in tool input.** Input lands in a model's context, so a tool reads secrets for other platforms (the `stream import` source credentials) from `ctx.env` and fails naming the missing variables. A host that prompts for them layers the answers over the environment for one invocation with `extendToolContext(ctx, { env })` (from `prepare`, return them as `env`), never as input fields. Non-secret options (an S3 bucket, a timeout) may be input.
- **A tool sees only the environment its host hands it.** `ctx.env` defaults to empty, never the live `process.env`, and tools never read `process.env` or `homedir()` themselves (the import journal needs `XDG_STATE_HOME` or `HOME` in `ctx.env`). The CLI passes `process.env` explicitly in `core/tool-context.ts`, and any prompt that checks for a missing value must check the same `ctx.env`.
- **Ambient credentials are opt-in.** `allowAmbientCredentials` lets a source adapter use credentials outside `ctx.env` (an AWS profile, SSO, an instance role). Only a host acting as the local user sets it; the CLI does, a shared tool server should not.
- **Tool errors are host-neutral.** A hint names input fields (`source`, `library`) and env variables, never a CLI command or flag. When CLI wording helps, the command adds it: `defineToolCommand`'s `onError(error, args)` rewrites a tool error (a typed error such as `SavedImportError` carries the fields to word it), or `prepare` fails first with CLI-worded checks.

### `defineToolCommand(def)`

Wraps a tool as a yargs command. The lifecycle is `prepare -> confirm -> run (spinner) -> after -> render`:

```typescript
export const registryRemoveCommand = defineToolCommand({
  tool: registriesDelete,
  command: "remove <registry-id>",
  builder: (yargs) =>
    yargs.positional("registry-id", { type: "number" }).option("force", { type: "boolean" }),
  progress: "Removing registry...",
  // Prompts, pickers, manifest lookups. Return CANCELLED to stop.
  prepare: async (args) => ({
    input: { registry: args["registry-id"] },
    confirm: () => confirm("Remove this registry?", { force: args.force }),
  }),
  render: () => logger.success("Registry removed."),
});
```

`--output json` prints the tool result verbatim and skips `render`, so a CLI run and any other host return the same document. Destructive tools must return a `confirm()` from `prepare`; `write` tools may. `prepare` may return `CANCELLED` (prints "Cancelled.") or `DONE`, when it has already finished the command itself (a dry run that invoked a read tool and printed its plan); `preRun`, `hidden`, and `epilogue` pass through to `defineCommand`. Three optional hooks cover what a single `render` cannot: `emit(result, args)` takes over printing entirely (alternate emitters like `--format rclone`), `json(result, args)` reshapes before the JSON print (mask a secret), `after(result, args)` runs CLI-local follow-up such as manifest cleanup for every output format, and `onError(error, args)` rewords a tool error for the CLI. `interruptible: true` turns the first Ctrl-C into an abort of `ctx.signal` so a long tool can stop cleanly and return (a second Ctrl-C exits).

Commands that orchestrate several tools stay on `defineCommand` and call `tool.invoke(ctx, input)` directly, building the context with `toolContext(config, { verbose })`.

### Adding a tool

1. Define it under `packages/cli/src/tools/<namespace>/index.ts`; commands import it from `@/tools/<namespace>/index.ts`, and the framework (`defineTool`, `ToolContext`) from `@/tools/index.ts`.
2. Put shared API calls in the namespace's `api.ts` and the normalized shape in `model.ts`. If the CLI already has that helper, move it and re-export from the CLI module so existing call sites keep working.
3. Wrap it with `defineToolCommand` in `packages/cli/src/commands/...`.
4. When the wrap removes a command's last direct client use, delete its entry from `PENDING_MIGRATION` in `core/tools-boundary.test.ts`.

---

## Effect commands

`packages/cli/src/core/effect/` is the CLI's edge for command families on Effect v3, and `@bunny.net/effect-kit` holds what such a family needs below the CLI. Neither names a family: `core/effect/fixture/` is a family that is not scripting, mounted only by its test, and it must keep working without an edit to the shared code.

### `effectCommands(family)`

A family calls it once with its layer and the error entries its commands share, and defines each command through the result. Both forms are built on `defineCommand`, unchanged, so help, flag grouping and the way an error is printed are the same for every command of the CLI, under `--output json` too.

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

export const showCommand = family.staged<{ id: number }>()({
  command: "show <id>",
  describe: "Show a widget.",
  builder: (yargs) => yargs.positional("id", { type: "number", demandOption: true }),
  prepare: (args) => Effect.as(requireLogin, args.id), // flags in; may prompt, may read
  program: (id) => Effect.flatMap(Widgets, (widgets) => widgets.get(id)), // the use case: no prompt, no output
  render: (widget) =>
    Effect.flatMap(Output, (output) => output.log(`${widget.Id}  ${widget.Name}`)),
  json: (widget) => ({ id: widget.Id, name: widget.Name }),
  errors: {},
});
```

The snippet is the fixture's `show`, shortened; `core/effect/fixture/widgets.ts` has the whole family. The fixture keeps its adapter layer beside its commands and hands the client's own type through its service; a real family keeps the layer in its package and returns its own domain types.

- **`staged`** is a command that is one use case: `prepare` turns flags into the input (it may prompt and read, and returns `Declined` when the person declines a confirmation), `program` is the use case, `render` prints text, `json` builds the `--output json` document, `exitCode` may return 1 to exit non-zero after the output is printed in full, and `after` runs once the output is printed, in every format but JSON. One exception is recorded, not a pattern to copy: `scripts show` reads its hostnames in `prepare`, because a warning about a pull zone that cannot be read has to reach stderr in every format and no stage after `program` may print under `--output json`. A second command that needs this is the moment to give the bridge a way to carry warnings in the result and print them in every format.
- **`flow`** is for a command that interleaves prompts, output and several use cases (`create`, `init`): one effect that prints its own text and returns the result `json` builds the document from. A flow the person declined returns `Declined` after printing its own line (`deploy`, at the question of a deploy with assets): the bridge then prints no document and exits 0, so `json` and `exitCode` are typed for a result alone.
- **Use cases never prompt and never print**, and the types hold it: `program` is not accepted if it requires `Prompt`, `Output`, `Browser` or `Interactivity`. Prompting, confirming and offering are stages around a use case, in the command.
- **One layer per invocation, built once**, and one scope: what a stage acquires is released before the process exits.
- **A command reaches an API through its family's package**, never by importing a generated client, `@effect/platform` or `@bunny.net/effect-kit/api`. For `bunny scripts` that package is `@bunny.net/scripting`, and `commands/scripts/family.ts` holds the family: its layer, the error-table entries its commands share, and the two failures that belong to the CLI stage and not to the model (`InvalidScriptId`, `NoScriptsToPick`). A command that has moved is defined with `scripts.staged` or `scripts.flow` from it; `commands/scripts/select-script.ts` is the picker and the link offer for those commands, `documents.ts` builds the JSON documents they share, and `interactive.ts`, the picker of the old stack, is gone since the last command that used it moved. `selector-flags.ts` holds the `[id]` and `--link` flags. Pull zones and hostnames are a second context in the same package, behind its own entry point, `@bunny.net/scripting/pullzone`; the family's layer merges the two, and a command joins them. Storage (the files of a storage zone, the assets of a project's directory, and the sync of one to the other) is a third, behind `@bunny.net/scripting/storage`, under the same rule: it and the scripting model do not import each other, nor it and the pull-zone context. Its ports are of two kinds, told by the credential each is given: `StoredAssets` and `ZoneMarker` (the one file of a zone that says which script its assets were last synced for) speak to a storage host with a zone's password, both from `storageLayer` and its one endpoint; `StorageZones` (the account's storage zones, found, read and added) speaks to the account's API with the account's key, from a layer of its own, `storageZonesLayer`, so that neither layer is handed the other's credential. The pull-zone context has a second port beside its hostnames, `PullZones` (a zone's origin and the two edge rules that run a script), which `pullZoneLayer` provides over the same client, so the family's layer, which merges `pullZoneLayer`, provides it already. A script's id and a storage zone's id cross a context's edge as that context's own brands, which a command makes. `scripts deploy` is the one command that uses `ZoneMarker`, `StorageZones`, `PullZones` and the sync, for a project whose configuration has `scripts.assets`. The family's layer provides the storage context's three layers (`storageLayer`, `storageZonesLayer`, `localAssetsLayer`), and where storage is reached is asked only when a port is first used, so a command that uses none asks nothing. `commands/scripts/storage-endpoint.test.ts` holds which files of `commands/scripts/` may import the context or the reader of where storage is reached, as a literal list: `family.ts`, `deploy.ts`, `assets-plan.ts`, `storage-endpoint.ts`, their tests, and `storage-regions.test.ts`. Another file that imports either fails it until the list names the file. The test matches static imports and re-exports (`from "…"`) only: a dynamic `import()` of the context passes it.
- **Effect `Schema` is the contract inside the Effect packages**: a family's package decodes what it reads (a manifest, a flag that becomes an identifier) and describes its values with `Schema`, where the tools layer uses Zod. The `--output json` document is built by the command's `json` from domain values, so its shape is the command's and is pinned by the snapshots, not derived from an API model.
- **`documentKeys` sets how the keys of a family's JSON documents are written.** A family may set `documentKeys: "pascal"` on `effectCommands`: the bridge then prints every key of its documents with a capital first letter. `bunny scripts` sets it, on the owner's ruling of 2026-11-27, made so that the commands that used to print the API's PascalCase body and the ones that printed the CLI's camelCase documents read alike. Its `json` functions build camelCase objects, and a document must not use data as a key, since the key would be rewritten. An error document is not a family's: it keeps `{ "error", "hint", "status", "field", "validationErrors" }` from `defineCommand`, whatever the family sets (owner, 2026-12-01).

### How a command ends

| Ending                                           | Printed                                                            | Exit |
| ------------------------------------------------ | ------------------------------------------------------------------ | ---- |
| A result                                         | the output, on stdout                                              | 0    |
| A result for which `exitCode` returns 1          | the output, in full, on stdout                                     | 1    |
| A declined confirmation (`prepare` → `Declined`) | `Cancelled.` on stdout                                             | 0    |
| A `flow` that answers `Declined`                 | what the flow printed itself, and no document                      | 0    |
| A failure                                        | the error, as below: on stderr, or as the JSON document on stdout  | 1    |
| A defect                                         | the unexpected error, on stderr, or as the JSON document on stdout | 2    |
| An interrupt (Ctrl-C)                            | nothing more                                                       | 130  |

One failure exits 2: `ApiUnreachable`, below.

On Ctrl-C the bridge interrupts the program, waits for its finalizers, and exits 130 itself; a second Ctrl-C exits at once. A command may hold a region the interrupt does not cut, for something that must not be left half done: `scripts deploy --force` creates a script and records it as one such region (`Effect.uninterruptible`, in the scripting package's `createRecorded`, whose write half is `recordCreation`: the id, then the linked zone); `scripts create` creates a script and records it in the working directory's `bunny.jsonc` (the run's file; under `--config`, the named file) as another (`recordCreatedHere`: the creation, the one write, and the removal of a link file read beside the written file), and `scripts init --deploy` runs the same region on the new project's file at its step 9; `scripts init` records its project before any script exists as one more (`recordProject`, at its step 7: the one write, or the removals alone when the record is refused, the removal of a type-only link the install wrote, and every line, with no request inside); `scripts link` and the picker's offer record an existing script as one more (`recordExistingHere`: the one write, the removal of what was at `.bunny/script.json` in the working directory (none under `--config`), and every line, a write's failure included, with no request inside); a deploy with assets creates a pull zone and writes its id as one (`createRecordedZone` in `commands/scripts/deploy.ts`, over `createPullZone` and `recordZone`); the merge of a link (`projectScript`) and the forgetting after a deletion (`deleteScriptForgetting`) are the others, beside a stand-in in the edge's fixture. **A region that creates and then records is one region, not two, and not `uninterruptibleMask` with a restored middle**: either loses the record to an interrupt between the creation and the write. `createRecorded` and `recordCreatedHere` both take the creation request and create inside the region, and each creates only with the value its preparation made (`Recordable`, `CreationRecordable`), so that what cannot be recorded is refused while nothing exists. What it says inside is guarded by the scripting package's `said`, so that a line that dies cannot undo what was done. The first Ctrl-C then waits for the region to end, and the bridge still prints nothing of a failure it finds beside the signal, so **whatever such a region learns it prints itself, inside the region**; the second Ctrl-C still exits at once. `deleteScriptForgetting` is the exception to that rule, recorded in its docblock: it answers a value that a staged command renders afterwards, so an interrupt during the forgetting lets the files be updated and ends the command with no line. `recordCreatedHere` says the creation and the write inside the region, and answers a value too: the warnings `create` prints from it afterwards (a kept name or type, a zone not added, a link not removed, a file above) are lost to an interrupt that arrived during the region, a limit recorded in its docblock; after an interrupt during `init`'s step 9, its kept-type line is not printed, and the custom domain, the browser offer and the CI secret do not run. `recordProject` prints every line of step 7 inside its region, so an interrupt there loses none of them. While a prompt holds the terminal, Ctrl-C is a key, not a signal: the prompt ends unanswered, which is a failure for a pick and a "no" for a confirmation, as on the rest of the CLI.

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

`--force` has a second meaning, by the owner's ruling of 2026-12-02: **a command that would create a resource nobody asked for by name on the command line (a script, a pull zone) requires `--force`, in a terminal too, and never asks.** `scripts deploy` is the first: a `bunny.jsonc` that names a script to create is deployed only with `--force`, and without it the command fails with its own error (`ScriptCreationNeedsForce`), which says what would be created. It is the same flag and the same `-f`; what differs is that there is no prompt it answers.

So two rules of `--force` stand on `scripts deploy`, and a change to either names which one it touches:

- **The script's creation is never asked about (owner, 2026-12-02).** It takes the flag, in a terminal too, as above.
- **A deploy with assets asks once, and `--force` answers (owner, 2026-12-03: "Ask once, --force answers").** When it would create a storage zone or a pull zone, sync into a storage zone that holds files and has no marker, remove every stored file and upload none, replace a pull zone's origin, or take over a rule that runs another script, it prints what it would do on stderr and asks `Go ahead?`, a gate. With `--force` the same lines are printed and nothing is asked. Where nobody can answer it prints the lines and fails with `ConfirmationNeedsForce`. This command does not call `requireConfirmable` first: whether anything is asked is known only after the reads, and the lines come before the refusal. A deploy that creates its script is never asked, since the first rule's flag is the second rule's answer. A storage zone marked for another script is refused whatever the flag.

**What a failure leaves behind is a warning before the failure (2026-12-04).** A command that fails after it has created or changed something says what stands, and what to do about it when the failure's own hint may not be printed, as a warning on stderr before it fails: `The assets are synced; no code was uploaded.`, `Storage zone "<name>" may have been created. Deploy again: a zone of that name is found and used.` The reason: `ApiUnreachable` is printed as an unexpected error, which in text mode is one fixed sentence (`An unexpected error occurred.`) and no hint, so a fact carried by the error's `hint` alone is lost exactly when the API could not be reached. An `error` stays one sentence, a `hint` says what to do and carries no fact, and a list of paths goes to stderr before the error, never into it.

A write that ends in `ApiDrift` has usually happened, and the adapters do not leave one there when they can tell: where a write's answer is not read, any 2xx whose body is JSON or absent is taken as done (`doneOnAnySuccess` in the kit's `api` entry; a declared 2xx that can carry a body, the certificate request's 200, is read by its adapter for the same reason), and what stays `ApiDrift` is a 2xx carrying text, which is a proxy's page for a request that may never have arrived.

**Storage is the exception to the paragraph above.** The storage hosts are not the account's API, and their wire is known from the source of `@bunny.net/storage-sdk` alone (the owner's ruling of 2026-12-03: no recording), which says nothing of which 2xx an upload or a deletion answers, or with what body. So there is nothing to read: any 2xx is "accepted" (`Accepted`, in `@bunny.net/storage-client-effect`), and **nothing counts as uploaded until a listing made afterwards shows the file with its length and its checksum** (`unverified`, in the storage context). `carryOutSync` removes nothing from a zone before that listing has shown every upload. A use case over storage that takes an accepted write for a stored file is wrong.

A decode failure quotes the response it failed on and an input failure quotes the request, so **no message, hint or JSON error document is built from a cause**: `describeCause` in the kit builds what `--verbose` prints, from field paths and what the schema expected, never the value found.

**An answer that holds more than redaction by name can be trusted with is neither traced nor quoted.** A whole storage zone or pull zone (passwords, keys, an origin's address, every rule) and the answer of `GET /user` (a name, an email address) are such answers. An adapter that sends one of those operations applies two pieces of the kit's `api` entry to it, and both: `untracedBodies` around the request, so that `--verbose` prints the request line, the status line and `Body: not shown`, and the transport neither clones nor reads either body; and `withoutAnswerBodies` around the whole operation, so that no `ApiDrift` or `ApiGarbled` it fails with holds or quotes the answer. `withoutAnswerBodies` is applied last, after `withApiFailures` and after `doneOnAnySuccess` or `undeclaredSuccessBody`, which read what it removes. It leaves `ApiRejected` as it is: the message, the field and the validation errors of a refusal are the API's own and are shown. The storage adapter applies `untracedBodies` alone, to the listing and to the read of a zone's marker: storage's failures keep nothing of an answer already. `scripts deploy` with assets is the one command that sends such requests; no request another command sends is wrapped, so no other command's trace changed.

### Old code inside a flow

`fromLegacy(() => promise)` runs code still on the old stack: a thrown `UserError` or `ApiError` becomes the failure `LegacyFailure`, presented exactly as that code would have presented it, and anything else stays a defect. It takes a function, not a promise, so the old code starts when the effect runs. `core/effect/legacy-imports.ts` lists every import a command on the bridge (one that imports the edge or the scripting package, or a command file that does) still takes from `commands/scripts/api.ts` or `interactive.ts` (the old helpers of the scripting commands: both are gone and stay guarded names), `@/core/hostnames/`, `@/commands/dns/`, a client factory of `@bunny.net/openapi-client` or `clientOptions`, each with its reason and a `// TODO(effect-migration):` comment above the import. The list only shrinks. One file is the seam between the two stacks for API work: `commands/scripts/hostnames/index.ts` builds the old core client from `ApiCredential` (the run's one credential, so `--verbose` prints one credential line and both stacks send one key to one host) and gives Bunny DNS over it as the `BunnyDns` service (finding a zone, its two offers, and linking the directory to a zone). It is the one place the account key is turned back into a string outside the generated client. Nothing on the legacy list adds a hostname, issues a certificate or sets force SSL: those go through the pull-zone context.

### The edge's services

| Service         | What it is                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `Prompt`        | `core/ui.ts`, unchanged. A gate and an offer are different operations: they decide exit codes  |
| `Output`        | `logger`                                                                                       |
| `Interactivity` | The questions commands ask about the terminal, which differ when one end is piped              |
| `Browser`       | Opens a URL                                                                                    |
| `ApiCredential` | `resolveConfig`, resolved once per run and only when a command asks; the key stays `Redacted`  |
| `HttpClient`    | The kit's transport, with the CLI's user agent and the `--verbose` lines                       |
| `Account`       | The account's id, from `GET /user`, asked once per run and only when a command asks            |
| `TlsProbe`      | One HTTPS handshake with a hostname: a certificate that verifies, one that does not, no answer |
| `DnsResolver`   | Whether a hostname is seen pointing at a target, from this machine and a public resolver       |

`Account` is a service of the kit's `api` entry, which a command may not import: a command takes the tag, the id's type and `AccountIdMissing` from `core/effect/account.ts`. `edgeLayer` provides the live layer over the run's own credential and transport (the family's layer does not), nothing is resolved or sent until a command runs `id`, and the answer or the failure is then kept for the run. `scripts deploy` is the one command that asks for it, and only for a deploy with assets whose configuration names no storage zone.

`TlsProbe` and `DnsResolver` are tags only in `core/effect/`: until the shared hostnames module moves, their live implementations wrap its functions and so sit with the family that uses them (`commands/scripts/domains/live.ts`), on the legacy list.

The kit's host services (`ProjectDirectory`, `ProjectConfig`, `ProcessRunner`, `Progress`, `EnvFile`) have their live implementations in `core/effect/host/`. `ProjectDirectory` owns every write under `.bunny/`: mode `0o600`, and no write through a symbolic link that leaves the project. It also owns the read and the removal of a file a command goes on to act on: `readPlain` and `remove` never follow a link, at the name or at `.bunny` itself, refuse what is not a plain file (`ProjectFileNotPlain`, which says which check failed), and `readPlain` reads no more than 64 KiB (`PLAIN_FILE_LIMIT`). `remove` unlinks the name itself, never where a link leads. `read` is unchanged: it follows links, and is for a caller that only reads. `ProcessRunner` starts a child without the CLI's own credentials in its environment. So a file in `commands/scripts/` or in the scripting package does not start a process or open a browser itself: the process guard in the boundary test refuses `Bun.spawn`, `Bun.$`, the process built-ins, the modules named in its `SPAWNING_MODULES` and `openBrowser` of `core/ui.ts` there, excepts no file since `scripts docs` moved, and says in its docblock what it does not see.

`ProjectConfig` can be bound to one file of any name for a run (`edgeLayer`'s `projectConfig`, an absolute path that `bunny scripts` resolves once from `--config`).

- `read()` then answers that file or `ProjectConfigNotAFile`, never searching.
- `readHere`, `creatableHere` and `createHere` act on it.
- `runFile()` says which file it is and whether it was given.
- `directory()` stays the working directory.

`ProjectDirectory` is never bound. `create`, `link` and the offer make the run's file with `createHere`. `createIn` and `creatableIn` serve `init`'s project alone, at its step 7 and its step 9. They are called in one file, through `creatableInProject` and `madeInProject`, which `core/effect/boundary.test.ts` holds.

### What guards it

`core/effect/boundary.test.ts` reads the imports each file really makes, under whichever spelling (`@/`, relative, or a package name; with or without the file's extension, and through `..` or a doubled slash), and fails when: a command imports a generated client, `@effect/platform`, the kit's `api` entry or a package's `testing` entry; the kit uses `Bun` outside `testing/`, its tests and its contract files, or imports the scripting package, the CLI or `prompts`; the scripting package (`packages/scripting/`) imports the CLI, `yargs` or `prompts`, uses `Bun`, or points a layer outward (`domain/` imports only `effect` and other domain files; `ports/` imports only `effect`, the kit's main and `api` entries, and domain files, so a value a port takes is a domain class and never something a use case declares; `ports/` and `usecases/` import no generated client, no built-in module, no adapter and nothing else of the package outside the three model layers; type-only imports count, since a generated type in a port's signature is what the layers are there to refuse), or lets a context housed beside the model (`pullzone/`, `storage/`: the rule's `CONTEXTS`) and the scripting model import each other, in either direction, or one housed context import the other; a service of the scripting package is declared outside `<module>/ports/`, or has no contract run in memory and over HTTP (a host port, which reaches the machine and not the API, runs its contract in memory and on its real adapter instead, in the test the rule's `HOST_PORTS` names: `TemplateSource`, `ProjectFiles`, `PackageManagers`, `LocalAssets`; a port whose HTTP adapter speaks to a host that is not the API runs it in memory and over that host's own listener, and is named in `LISTENER_PORTS`: `StoredAssets` and `ZoneMarker`; a port on neither list owes the run in memory and on both mounts of the fake API, which is where `StorageZones` and `PullZones` are, since their adapters speak to the account's API); `core/effect/` imports the scripting package, a file under `commands/` (an import of types alone and a test included), a client factory of the old stack or `clientOptions`; anything in the kit or the edge reveals a redacted value outside a test; a file of the scripting package or of `commands/scripts` reveals one, other than the adapter that sends a script secret and the seam that hands the account key to the old client; the storage client (`packages/storage-client-effect/`) reveals one anywhere but in `client.ts`, once, where a zone's password goes into its header; the storage client imports anything but `effect`, `@effect/platform` and its own files (`bun:test` in a test), tests included, uses `Bun` outside a test, or has a test that builds a client without its loopback guard or names a transport of its own (`storageClientRule`); a file of the workspace (every `.ts` file under `packages/`, whatever directory it is in, a build's `dist` and `.d.ts` files apart, and under `scripts/`) imports the storage client, a type included, other than the storage adapter, that adapter's test and the loopback helper of the scripting package's tests (`storageClientImporterRule`); a test or a contract file under `packages/scripting/src/storage/` builds an HTTP adapter of the context (the files' or the marker's, or the marker's read or write on their own), the storage layer or a client without one of the two loopback helpers, or names a transport of its own (`storageTestRule`); a host service's contract is not run both in memory and live; the kit's `Account` has no contract file, or the test beside it does not run that contract under both of its labels, on the test implementation and on the live layer over a listener (`accountContractRule`, written for that one service: no rule asks a contract of any other service of the kit outside `host/`); the `[install]` table of `bunfig.toml` says anything but the release age and the three excluded client packages; or the legacy list and the tree disagree, in either direction. Each rule has planted offenders in the same file. The package rules name the scripting package, the one family's package so far, and the storage client it is built on: the process guard reads the client too, since it holds a zone's password. A second family adds its package to the test.

A port has a `<port>.contract.ts` beside it, stating its behaviour once, and every implementation runs it from a `*.contract.test.ts`. For the kit's host services that is two files per port, because the kit cannot import the CLI: the kit runs the contract in memory, and `core/effect/host/` runs the same contract against the live implementation. `Account` is the kit's one service that is not a host service: it speaks to the API, so the CLI has no second implementation of it, and its contract and both runs are in the kit (`src/api/account.contract.ts`, run by the test beside it on `fixedAccount` and on the live layer over a loopback listener of the test's own). A port of a family's package has both files in the package, and its contract runs against the in-memory adapter and against the HTTP adapter over the fake API, in memory and on a loopback socket; the boundary test fails when a port of `packages/scripting/` has no contract, or a run that leaves out either one. A port of a package that reaches the machine and not the API (a host port: `TemplateSource`, `ProjectFiles`, `PackageManagers`, `LocalAssets`) has no HTTP adapter: its contract runs in memory beside it and on its real adapter, in the package when the adapter can be run on a temporary directory, and in the CLI when it needs the CLI's own process runner, as `git clone` does. The boundary test holds the list of host ports and where each one's adapter run is. `@bunny.net/effect-kit/testing` has the runner, `effectTest` for `bun test`, the in-memory host services, and `fakeApi(handler)`, which mounts one request handler both in memory and on a loopback socket, behind the real transport.

A third case, by the owner's ruling of 2026-12-03: **a port whose HTTP adapter speaks to a host that is not the API runs its contract in memory and over that host's own listener**, under the labels `"in memory"` and the one `LISTENER_PORTS` gives (`"over the storage listener"` for `StoredAssets` and for `ZoneMarker`, whose adapter is `http-zone-marker.ts`), and its test does not loop over `MOUNTS`. The reason is the storage endpoint: in a run that is not against production it can name only a loopback address with a port (`storageEndpointFrom`), and the fake API's in-memory mount has no address of that form, so the HTTP adapter cannot be mounted there. It is tested over a listener of its own, started by a helper of `packages/scripting/src/testing/storage.ts` (`storedAssetsOverListener`, `zoneMarkerOverListener`). For those two ports the two mounts of `scriptingOverFake` therefore mean something else than for the API's ports: `"in memory"` gives the in-memory `StoredAssets` and `ZoneMarker` over the fake storage host's store, with no listener and no HTTP adapter, and `"over a loopback socket"` gives the two HTTP adapters, from one storage layer, over a second listener. `LocalAssets` is the file-system adapter on both. `StorageZones` is the storage context's one port that speaks to the account's API: it is on neither list, goes through the fake API on both mounts as the scripting ports do, and a zone the fake API creates is in the fake storage host's store with its password. What holds the in-memory port to the HTTP adapter is the contract, as for any port.

**No test sends a request to a storage host.** The storage client's table of hosts is production's, so a test that builds a client, an HTTP adapter of the context or the storage layer builds its transport through a helper that refuses any first hop but a loopback literal: `@bunny.net/storage-client-effect/testing` for the client's own tests, `packages/scripting/src/testing/storage.ts` for the context's. The guard does not see a redirect, which the native `fetch` follows; a test's redirects name loopback addresses themselves.

---

## Global flags

Registered on the root yargs instance with `global: true`, available on every handler's args object.

| Flag        | Alias | Type      | Default     | Description                                               |
| ----------- | ----- | --------- | ----------- | --------------------------------------------------------- |
| `--profile` | `-p`  | `string`  | `"default"` | Configuration profile to use                              |
| `--verbose` | `-v`  | `boolean` | `false`     | Verbose/debug output                                      |
| `--output`  | `-o`  | `string`  | `"text"`    | Output format: `text`, `json`, `table`, `csv`, `markdown` |
| `--api-key` |       | `string`  |             | API key; takes priority over profile and environment      |

Root instance also sets: a branded landing page as the `$0` default command, `recommendCommands()`, `strict()`, `.version()`, `.help()`, and `.completion()`. Global options sit in their own "Global Options:" help group so command flags read first.

The `.fail()` handler prints the error, a "Did you mean" suggestion when a top-level command or flag is a near miss (`core/suggest.ts`; yargs' own recommendation only fires below the root because of the `$0` default command), and a one-line pointer to `--help` instead of dumping the full help text. Under `--output json` it emits the same `{ error, hint }` payload command errors use.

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
- **`ApiError`**: extends `UserError`. Carries `status`, optional `field`, optional `validationErrors[]`. A 401 is rewritten by `defineCommand()` through `unauthorizedError()`, which names the credential source (flag, env, profile, or none loaded).

The bunny.net APIs return two different error shapes. `authMiddleware()` in `packages/openapi-client/src/middleware.ts` normalizes both into `ApiError` in an `onResponse` handler, so command code never touches raw HTTP errors:

- RFC 7807 (`title`/`detail`, used by Magic Containers) maps to `ApiError(detail || title, status, undefined, errors)`.
- `ApiErrorData` (`Message`/`Field`/`ErrorKey`, used by Core and Compute) maps to `ApiError(Message, status, Field)`.
- An empty body gets a sensible default message per status code.

Under `--output json` the error payload carries all available context (`error`, `status`, `field`, `validationErrors`).

`defineCommand()` also normalizes every 401 to one message with a hint naming the credential source (flag, env, or profile) and the matching `bunny login` command, and rejects `NaN` on any `type: "number"` option or positional before the handler runs, so a typo like `--ttl abc` never reaches the API.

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

All of this lives in `core/ui.ts`. The rules here are load-bearing.

**Always import `prompts` from `core/ui.ts`, never from the `prompts` package.** The raw library spins at 100% CPU when stdin hits EOF. The wrapper refuses non-TTY stdin up front. `ui.test.ts` carries a ratchet test that fails if any file outside `ui.ts` imports the library at runtime.

**Piped prompt answers are deliberately unsupported.** Flags and `--force` are the automation contract. `prompts.inject()` still works in tests.

| Helper                                                 | Behaviour                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readPassword(message)`                                | Masked input                                                                                                                                                                                                                                                                                          |
| `confirm(message, opts?)`                              | Gate by default: if stdin closes before an answer it throws, so the command exits non-zero. Pass `optional: true` only for offer-style prompts ("link this directory?", "save to .env?") where declining is normal and the command should continue.                                                   |
| `confirmTyped(...)`                                    | Type-the-name confirmation for destructive actions                                                                                                                                                                                                                                                    |
| `requireConfirmable(output, { force, message, hint })` | Guard called immediately before a `confirm()` that gates a destructive action. Returns silently under `force` or when interactive; otherwise throws with `hint`. Without it an unattended run blocks forever on a prompt nobody can answer, and the prompt lands on stdout ahead of the JSON payload. |
| `spinner(text)`                                        | `ora` spinner, auto-silenced when stdout is not a TTY                                                                                                                                                                                                                                                 |

---

## Agent & scripting compatibility

The CLI must be fully usable by agents, scripts, and pipelines.

- **Prompt for what can be asked for.** A required value the user could type or pick in a prompt (a name, an ID, a local file, a URL) is an optional positional (`[file]`, not `<file>`), asked for interactively and rejected with a usage hint otherwise. A bare `<arg>` lets yargs fail with "Not enough non-option arguments" before the handler can prompt. `localFileArg()` in `core/file-arg.ts` handles local file paths.
- **Every prompt has a flag equivalent.** Confirmations get `--force`; text and password input get a named flag. If a required value is missing and no flag supplied it, **error immediately rather than blocking on stdin**.
- **Under `--output json`**: valid JSON on stdout, one object or array per command. Errors are JSON too (`{ "error": ..., "hint": ... }`), handled by `defineCommand()`, for every family: a family's `documentKeys` reaches its documents, never its errors. No spinners, no colors, no tables, no blank lines. Exit codes still apply.
- **Prompts are suppressed entirely under `--output json`**, so flags become the only way to opt into follow-up behaviour. Commands with interactive follow-ups expose paired flags (`--link`/`--no-link`, `--token`/`--no-token`, `--save-env`/`--no-save-env`) and report what happened in the JSON payload.

### Agent skill installer

`bunny skills install` writes the shipped `skills/bunny-cli/` skill into the user's environment so coding agents discover the CLI at all. The generic machinery is in `core/agent-skill.ts` so future per-resource skills can reuse it.

- **Project install (default)**: upserts a marked block (`<!-- bunny-cli:start/end -->`) into the project's `AGENTS.md`, and writes the full skill to `.agents/skills/bunny-cli/`, adding `.claude/skills/bunny-cli/` when the project uses Claude Code. Markers are per-skill so several blocks coexist; a malformed block (missing, reversed, or duplicated marker) errors instead of guessing.
- **Global install (`--global`)**: writes to `~/.agents/skills/bunny-cli/` (the cross-tool Agent Skills directory) and `~/.claude/skills/bunny-cli/`. Nothing project-local is touched.
- **Installing into the home directory is refused.** Per-user config dirs would otherwise read as project markers and apply to every directory you work in. The filesystem root is refused for the same reason. Removal is still allowed there so a stray `AGENTS.md` can be cleaned up, but it strips only the marked block.
- **Symlink escapes are refused**, so a checkout cannot plant links that make the installer overwrite unrelated files. Symlinks resolving inside the project are followed.
- **`SKILL.md` is a completion sentinel**: boundary-checked, removed first and written last per root, and the installed check requires every global root. Partial installs and failed refreshes therefore re-offer.
- **Single source of truth**: `commands/skills/content.ts` embeds `skills/bunny-cli/**` at bundle time via Bun text imports, so the installed skill is always the shipped one. `content.test.ts` fails if `SKILL.md` routes to a reference that is not embedded.
- **Experimental namespaces stay out** of the skill and the AGENTS.md section (`apps`, `registry`); add them back when they graduate to the visible command list in `cli.ts`.
- **Onboarding nudges**: `bunny login` makes a one-time interactive offer (`--install-skill` / `--no-install-skill` decide it without prompting). Users who authenticate another way get a one-time passive stderr hint instead. Both share one marker file in the XDG cache dir, so users see at most one. The marker is written on a decline or a successful install only, so an interrupted prompt re-offers.

---

## Local context: `.bunny/` manifests and `bunny.jsonc`

Two different things with strict roles. The `bunny scripts` family is the one exception, by the owner's rulings (2026-12-01, 2026-12-02 and 2026-12-07): see "The `scripts` section" below.

| Concern   | `.bunny/<resource>.json`                                                                                                                                                                                                                                                                                                                                                                                                                               | `bunny.jsonc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose   | Link this directory to a remote resource ID                                                                                                                                                                                                                                                                                                                                                                                                            | Declared config: app, sites, containers, regions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Author    | Machine (written by a family's `link`; `.bunny/script.json` by none since 2026-12-07, and removed by a `scripts` command that merges it, by `scripts delete`, by `scripts create` when it read one beside the file it wrote that names no script, by `scripts link` and the picker's offer, whatever it holds, in the working directory they wrote `bunny.jsonc` in, and by `scripts init` when the template's install wrote one that names no script) | Human, plus machine (`init`, `pull`; for `scripts.id`: `scripts deploy --force`, `scripts create`, `scripts init --deploy`, `scripts link`, the merge of a link, the picker's offer, and `scripts delete`, which removes it; for `scripts.pullZones`: `scripts deploy` with assets, for a zone it creates, and `scripts deploy --force`, `scripts create` and `scripts init --deploy`, for the zone linked to a script they create; `scripts create`, `scripts init`, `scripts link` and the picker's offer also write `scripts.name` and `scripts.type`, the section itself, and a new file with `$schema` and `version`; `scripts init` alone removes a template's `scripts.id`, `scripts.pullZones` and `scripts.assets.binding` and replaces its `scripts.name`) |
| Committed | No (gitignored)                                                                                                                                                                                                                                                                                                                                                                                                                                        | Yes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Shared    | No (per-developer)                                                                                                                                                                                                                                                                                                                                                                                                                                     | Yes (team-wide)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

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

`core/bunny-config.ts` owns discovery and raw reads (`findConfigRoot`, `configPath`, `configExists`, `readBunnyConfig`), shared by the apps and sites flows. A command on Effect finds the file through the kit's `ProjectConfig` instead; `core/effect/host/project-config.walks.test.ts` holds the two searches to the same directory wherever both can look. The apps `config.ts` layers validation and resolution (`resolveAppId`, `resolveContainerId`, `resolveContainerRegistry`); the sites `loadSiteConfig` validates only the `sites` block, so a sites-only file needs neither `version` nor an `app` block. The apps flow does require `version` and errors with a hint to run `apps pull`. There is no migration runner yet; the first breaking shape change ships one alongside its transform.

#### The `scripts` section

Under `--config` (owner, 2026-12-07 and 2026-12-08), read "the named file" for every `bunny.jsonc` this section names: the nearest one, and the working directory's for `create`, `link` and the offer.

- No `.bunny/script.json` is read, merged or removed, except that `delete` removes the one beside the named file when it names the deleted script.
- Nothing above the file is looked for.
- `create --domain` remembers no DNS zone.

Every `bunny scripts` command that needs a script (`show`, `stats`, `env *`, `deployments *`, `domains *`, `delete`, `deploy`) reads a `scripts` section (`id`, `name`, `type`, `main`, `engine`, `pullZones`, `assets`) from the nearest `bunny.jsonc`. Every one of them decodes the whole section; only `deploy` acts on `pullZones` and `assets`. `scripts init` writes the `bunny.jsonc` of the project it makes and no other; it reads the ones below the project to name those that hold a template's records, and looks for one above (below). `link`, and the picker's offer outside a configured project, write the `bunny.jsonc` of the working directory alone, by the owner's rulings of 2026-12-07; they look above only to name the file that is no longer the nearest (`readAbove`, by name). They make the file, add the section, or fill a section with no `id`; with the same `id` they write nothing; with another, `link` refuses and the offer warns. One pure function says which (`existingRecord`). The model is one `bunny.jsonc` per script, the nearest winning, as in Wrangler: each package of a monorepo has its own, so a file above, whatever it holds and whether or not it can be read, is named and never written by them. The offer's configured branch is the other half of the model: below a section with no `id`, here or above, it writes `scripts.id` into that nearest file, so the subdirectory belongs to that project (owner, 2026-12-07). Neither `link` nor the offer records a DNS script; the merge, which knows no kind, can still write one from a link file an earlier version wrote. The offer is not made in a directory with no `bunny.jsonc` below one that has no `scripts` section: a file made there would hide that one from `bunny apps` and `bunny sites`, so it takes `--link`. `create` reads the `bunny.jsonc` of the working directory alone (`ProjectConfig.readHere`; the search upward is made only where no file is here, and only to say that the file above is no longer the nearest) and records the script it creates there, by the owner's rulings of 2026-12-04 ("We want to have create creating a bunny.jsonc instead"; on the working directory's file and not the nearest one above: "Working directory is fine"): it makes the file, adds the section to a file that has none, or writes the keys a section with no `id` lacks, and writes no link file. It takes its default name and type from a section that names no script, and says so (`Using <path> (scripts.name, scripts.type)`). It refuses, before any question, the login and any request, where the directory cannot become the new script's project: a link that counts names a script or cannot be read, the section has an `id`, or the file cannot take the write. One pure function of the project module says which (`creationRecord`, in `domain/recording.ts`), and `--no-link` is the form that reads and writes no `bunny.jsonc`. Three rules of this chapter do not hold for the family, on the owner's rulings of 2026-12-01 ("if we have a bunny.jsonc present, then the bunny scripts deploy shouldn't follow the .bunny folder … & only leverage the bunny.jsonc file") and of 2026-12-02, which extended the first to the other commands and revised it for a section that names no script ("Can't we detect if we have a .bunny/script.json & merge it to a bunny.jsonc?"):

- **The roles are not strict.** With `scripts.id` set, the script is that id and `.bunny/` is not read. Without it, and with no id typed, one file is read: `.bunny/script.json` in the directory of that `bunny.jsonc`, with no search upward and none downward. A link there that names a script is merged: its id is written into the file and the link file removed, by every command but `delete`, which uses the link without writing it. A link there that cannot be used fails the command (`ScriptLinkUnusable`); it is never read as "no link". One more read: `delete`, once the script is deleted, reads that same link whatever named the script, and removes it when it names the deleted one.
- **The resolution order is not flag, then manifest.** It is the argument, then `scripts.id`, then the link beside the file, then what the command does with no script: the picker in text mode, with an offer to write `scripts.id` (the commands on `selectScript`); a script to create when the section has a `name` (`deploy`, with `--force`: created, and its id and its linked zone written into the file); otherwise `ScriptsIdMissing`. The manifest search (the nearest `.bunny/script.json`) is used only when the nearest `bunny.jsonc` has no `scripts` section; there nothing changed, and the resolver creates no file and no section. (`scripts create`, `scripts init` and `scripts link` do, and none is a caller of the resolver; the picker's offer does after the resolver has answered, outside it. Which link counts for them is decided inside the project module: `prepareCreationRecord` for `create` and for `init`'s creation, and `recordProject` for `init`'s record, each gather the file and the link and judge them in one call, to refuse or to take the remembered kind. No command reads that link itself.)
- **`bunny.jsonc` holds an account-scoped identity**, `scripts.id`, and it is committed. The apps model's "no account-scoped identities" stays true of `app`.

**One place says the mode, and one resolver serves every command.** `scriptTarget` (`packages/scripting/src/project/domain/deploy-target.ts`) is the one function that says whether a command runs in link mode or in configuration mode; `fileTarget` beside it is the file half, for `deploy`. One use case, `projectScript`, resolves the script in both modes and is the one place a link is merged. One CLI helper, `resolveProjectScript` (`commands/scripts/project-script.ts`), is what the call sites (`selectScript`, `targetZone`, `delete`, `deploy`) call: it reads the configuration, runs the use case and prints the merge's lines and the `Using <path>` line. No command decides the script's mode again: a project that names none is failed by `noScript`, which reads where the model says a pick would be remembered. One question is still asked of the configuration outside the model, by `deploy` alone and for its file: with no file to deploy, it says `scripts.main` is missing when there is a configuration and that no file was given when there is none. No command that needs a script reads the link beside a file itself. `scripts create` and `scripts init` resolve no script. Which link counts for them is decided inside the project module, by `prepareCreationRecord` and `recordProject` (`linkTextBeside` beside a section, `nearestLinkFile` otherwise; neither is exported from the package's entry any more), to refuse on a link that names a script and to take the kind a link remembers. `create` reads a link as text itself only under `--no-link` (`linkFileText`), for the kind alone. With an id typed, a command that takes only the script from the configuration passes over a `bunny.jsonc` it cannot read as one (owner, 2026-12-03); `deploy` asks for the file with `file: "needed"` and fails on it; `link` judges the working directory's file itself and refuses one it cannot use, whatever is typed. The failures of this (`ScriptsIdMissing`, `ConfiguredScriptNotFound`) are defined in that file, and `onNamedScript` there is the one place a 404 on an id written in the file gains the hint that names the file; an id that was typed is never rewrapped. `deployTarget` and `resolveScript` are gone: a second resolver is a finding.

**A merge never fails the command, and a failed edit after a deletion never fails `delete`.** What each came to is a value (`MergeOutcome`, `ChosenOutcome`, `Forgotten`) that the command words. A link that cannot be read does fail the command. Two regions are not cut by an interrupt: the merge's write with the removal of the link (in `projectScript`), and, in `deleteScriptForgetting`, taking the script out of the project once the API has answered. The deletion request itself stays interruptible.

How it is read: `ProjectConfig` (kit) hands over the file's text and knows no section; `decodeScriptsConfig` (`@bunny.net/config`, Zod) decodes the section into a value or a list of issues that quote nothing of the file; the family's reader (`commands/scripts/project-config.ts`) turns that into the scripting package's own values through its constructors and words each issue. `assets` and `pullZones` are the exception: the reader answers them as decoded and imports neither the storage nor the pull-zone context, and `deploy.ts` makes those contexts' values from them, a refusal there being an issue of `ScriptsConfigInvalid` with the key's whole path. **Zod stops at the command**: neither `packages/scripting/` nor `packages/effect-kit/` imports `zod` or `@bunny.net/config`, type-only imports included, and the boundary test holds it. The root `BunnyConfigSchema` carries `scripts` as an unknown value, so an apps or sites command keeps the section when it writes the file and can never fail on it.

**Every writer must edit surgically.** A new file is serialized fresh with `$schema` and `version` first, but an existing file goes through `syncJsonc()` in `core/jsonc.ts` so comments, key order, and sibling blocks survive.

The family writes `scripts.id` and `scripts.pullZones`, and, from `create` and `init`, and since 2026-12-07 (owner) from `link` and the picker's offer, `scripts.name` and `scripts.type`; each also adds the section to a file that has none and makes a file where there is none, and `init` takes a template's records of its account (`scripts.id`, `scripts.pullZones`, `scripts.assets.binding`) out of the file it was handed, with the template's `scripts.name`. Nothing of it goes through `syncJsonc()`. `recordScriptId` (`@bunny.net/config`) makes one insertion at one place and runs no formatter, and checks its own result (`isRecordingOf`: the same file with that id and nothing else); `removeScriptId` is its reverse, one deletion checked by `isRemovalOf`. `recordPullZone` writes one entry into a section that lists no pull zone, and `recordPullZoneId` an id into an entry that has a name and none; each is one insertion with a law of its own (`isPullZoneRecordingOf`, `isPullZoneIdRecordingOf`), and nothing ever appends to a list that has entries. `withCreatedScript` is `create`'s one edit, for its three forms: the whole text of a new file, serialized fresh with `$schema` and `version` first; a `scripts` section appended to a root that has none; the given keys inserted into a section with no id, placed as `recordScriptId` and `recordPullZone` place theirs. Its law is `isCreatedScriptInsertionOf` (the text before plus exactly the keys handed in, every byte outside the insertions unchanged), and `scriptsRootOf` is the reader that says, without a section, whether a root is blank, broken, or an object, and with which `version`; whether there is a section is the decoder's to say. `withoutTemplateRecords` is `init`'s other edit: it takes `id`, `pullZones` and `assets.binding` out of the one `scripts` section, whether or not it decodes, and the `name` unless it is the one to keep, one deletion per key with its comma and every other byte unchanged; it answers nothing where the decoder reports a key of `scripts` written twice (in `assets` and the `pullZones` elements too), where `scripts` is written twice or is not an object, and where a comment is beside a key it would remove. Keys are matched by their decoded value, so an escaped `"id"` is `id`. Its law is `isTemplateRecordsRemovalOf` (no account key left in any occurrence, read by the lenient reader `templateRecordsOf`, and none where the decoder reads the result as a configuration), and `templateRecordsOf` is the reader that says what a template's text holds, reached only by the section's fixed paths. The rule of every recording is said once, in `domain/recording.ts` (`recordingChange`, `removalChange`, `zoneRecordingChange` for a pull zone, `creationRecordChange` for `create`'s write and `init`'s creation, and `projectRecordChange` for `init`'s record before any script exists, which composes the removals and the insertion over the text at the write and catches its own throw): an id found in the text is not overwritten, a text the edit cannot place its insertion in is left, and a throw of the edit is a refusal. Of an API's answer, what reaches the file is a script's id, a zone's id, a zone's name only when `recordableZoneName` takes it (not empty, no character that is not seen, at most 60 characters), and, from `link` and the offer, the script's kind and its name (below), each written as JSON writes a string. The `scripts.name` that `create` writes is the name that was asked for, held to the section's own rule (`configuredNameFrom`) and left out when that rule refuses it; it is never the name the API answered. The `scripts.name` that `link` and the offer write is the script's name on bunny.net, held to `configuredNameFrom` and left out when that rule refuses it, with no length bound (owner, 2026-12-07). The `scripts.name` that `init` writes is the base name of the project's directory, held to the same rule; where the rule refuses it, the template's name is removed and none is written. The `scripts.type` is the kind that was asked for. The write is `ProjectConfig.rewrite`, which opens the file once, reads and writes through that one descriptor and sets the length last, so the id goes to the file that was read and the file is at no moment empty. A file made new is `ProjectConfig.createHere` for `create`, `link` and the offer (the working directory's `bunny.jsonc` unbound, the named path bound), and `createIn(directory)` for `init`'s project, at step 7 and at step 9: one exclusive open (`wx`) with the default mode, so a file or a dangling link that has the name by then is refused and never written over or through. The order for `deploy --force` (can it be recorded, create, record) is a use case of the scripting package, `prepareRecording` and `createRecorded`, handed the edit as a function, as `projectScript`, `recordChosenScript` and `deleteScriptForgetting` are; `create`'s is `prepareCreationRecord` and `recordCreatedHere`, handed `withCreatedScript` and the decoder likewise; `init`'s record at step 7 is `recordProject`, handed `withoutTemplateRecords`, `withCreatedScript`, `templateRecordsOf` and the decoder, and its creation at step 9 is `prepareCreationRecord` and `recordCreatedHere` on the project's directory. **The order of the two writes for a script `deploy --force` creates is `recordCreation`'s**: the id first, and the linked zone only once the id is written, since a file that lists a zone and names no script would be a zone set up for a script the next deploy does not know. **`create` records in one write** (`recordCreatedHere`: one `rewrite`, or one `createHere`; at `init`'s step 9, one `madeInProject`, which makes the project's file with `createIn`), so its id is never in the file without the rest; `init`'s step 9 is the same call. **`link` and the offer record in one write** too (`recordExistingHere`), or none when the section names the script already. **`init`'s step 7 writes at most once** (`recordProject`: one `rewrite` or one `createIn`, or, when the record is refused, the removals alone through the same change), and none when nothing is to change. **`init` changes only the project's own `bunny.jsonc` and `.bunny`**: a `bunny.jsonc` or `.bunny/script.json` in a directory below is never written, and after step 7 each one that names a script, a pull zone or a binding is named in a warning (the owner's ruling of 2026-12-04, "Warn, name them"), found by `ProjectFiles.filesBelow`, whose walk is the domain's `directoriesBelow` (8 deep, at most 10000 directories, never into `node_modules` or `.git`, no link followed) and whose reads are plain files within the family's bounds, and judged by `nestedRecordOf`. For both commands a file that cannot take the record refuses the creation, because without the record `deploy --force` would create a script on every run: `prepareRecording` for `deploy --force`, and `prepareCreationRecord` for `create`, which tries the edit on the file's text with stand-in values holding exactly the keys the run would write. So for `deploy --force` a file that can take the id and not the zone does not refuse (the zone is a second write, and a warning gives the entry), and for `create` a file that cannot take the zone refuses a run that asks for one and not a run with `--no-pull-zone`. A pull zone a deploy creates for its assets is recorded by `prepareZoneRecording` and `recordZone`, prepared before the login so that a file that cannot take it refuses the deploy while nothing has been done. Unlike `ProjectDirectory.write`, which refuses a symbolic link that leaves the project, `ProjectConfig.rewrite` follows a link named `bunny.jsonc` for a file handed out by `read` or `readHere`: the file is the user's own configuration wherever they keep it. A file handed out by `readPlainIn`, `createIn` or `createHere` (`init`'s, a template's, and the file `create` and `link` make) is remembered as `nofollow` and rewritten with `O_NOFOLLOW`: a link put at its name is refused (`ELOOP`), and `readPlainIn` refuses a link at the name before it reads anything (`ProjectFileNotPlain`).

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
- **The storage client is not a generated client.** `@bunny.net/storage-client-effect` takes its credential as an argument, since a zone and its password are known only at run time, and it is behind one adapter (`storage/adapters/http-stored-assets.ts` in the scripting package) so that it can be swapped for a published client by changing that file. That file is the one source file that imports it: the adapter of `ZoneMarker` (`http-zone-marker.ts`) is built on the `markerRead` and `markerWrite` that file exports for the package, and imports no client. Where storage is reached is decided once, by `storageEndpointFrom` in the storage context: the region table, or one loopback address given in `BUNNYNET_STORAGE_URL`; and when the API's address was given for the run and no storage address was, storage is refused, so that a zone password from another API never goes to the production storage hosts (the owner's ruling of 2026-12-03).
- **What is asked once per run goes through `settledOnce`** (`@bunny.net/effect-kit/api`), not `Effect.cached`: it keeps a success or a failure, runs once for concurrent first uses, and keeps nothing of a first use that was interrupted from outside, where `Effect.cached` would fail every later use with that interruption. `apiClient` keeps the credential with it, `storageLayer` the storage endpoint, and the kit's `accountLayer` the account's id.
- **Map failures with `withApiFailures`** at the adapter, and to a domain error where a use case reacts to the refusal.
- **Read an answer into the model with `readAnswer(schema, operation, status)`**: the specs mark most fields optional, so an adapter states with its own schema what its model cannot do without, and an answer that lacks it is `ApiDrift`, described by field and never by value.
- **Transport is the CLI's one `HttpClient` layer**: the user agent and the `--verbose` lines live there. A header set per call, or a second client built in a command, is wrong.

### Type conventions

In a family's model on Effect, the vocabulary is the other way round on purpose: the domain defines its own types, a generated type appears only in an adapter, and the adapter maps between them. The one other place is the package's fake of the API under `testing/`, which stands on the wire's side: it types its answers by the generated schemas so that a client upgrade that changes one fails a test. `testing/marked-pull-zone.ts` and `testing/marked-storage-zone.ts` stand there too, type only: each is a whole zone as the API can answer it, with a canary in every field, for the tests that search what an adapter and a command print. The rule below is for command code on the `openapi-fetch` clients.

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
- **Each setting area is a mountable factory** like `createHostnamesCommands` in `core/hostnames/`, taking `{ commandPath, target, targetPositional, resolve(args), hiddenAliases }`. The resolver is the only per-surface difference: `--id` at the root, the linked manifest for scripts, the CDN endpoint for apps. `targetPositional` appends an optional trailing positional so each mount matches its namespace's convention.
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
- **Wildcard hostnames can shadow deeper names** at the edge. `reportIssuedCertificate()` TLS-probes the hostname (retrying once) and warns instead of printing "Live at" when the edge answers with a bad certificate.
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

CI runs `bun run typecheck` and `bun test` on every PR. The scripting scope check (`scripts/check-scripting-scope.ts`) is no longer a CI step; run it by hand for scripting work.

---

## Adding a new command

1. Create a directory under `packages/cli/src/commands/` for the domain.
2. `index.ts` with `defineNamespace()` for a group: a namespace is a directory whose `index.ts` calls it. A `.ts` file per leaf with `defineToolCommand()` over a tool in `packages/cli/src/tools/` (or `defineCommand()` calling `tool.invoke()` when one command orchestrates several tools). In a family that has moved to Effect, the leaf is `family.staged()` or `family.flow()` over a use case in the family's package, and steps 7 to 10 are the edge's: `requireLogin` checks that a key is configured (the key itself reaches the client through `accountAccess`, see "Effect clients"), output is `Output`, an expected failure is a tagged error with an entry in the error table, and a confirmation is `Prompt.gate`.
3. Define flags in `builder`. Use positionals for required arguments (`command: "create <name>"`).
4. **Add a flag equivalent for every prompt** so the command is fully scriptable.
5. Use `preRun` for validation that should block execution.
6. Read `profile`, `verbose`, and `output` straight off the args object.
7. Resolve config with `resolveConfig(args.profile, args.apiKey, args.verbose)`.
8. Use `logger` for all output. **Every command returning data must support `--output json`**, handled first.
9. Throw `UserError` for expected failures; let unexpected ones reach the factory's catch.
10. Guard destructive confirmations with `requireConfirmable`.
11. Register the command in `packages/cli/src/cli.ts`.
12. Update `packages/cli/README.md`. Update this file only if you changed a **rule**, not a command.
13. Regenerate the help snapshots. `packages/cli/test/snapshots/` pins the root help, each namespace's help and the completion script, so a new, moved or re-described command fails `bun test` until you run `UPDATE_SNAPSHOTS=1 bun test packages/cli/test/snapshots/snapshots.test.ts` and commit the changed snapshots after reading their diff. For a command under `bunny scripts`, add scenarios too: `packages/cli/test/snapshots/README.md` says how. `scripts/check-scripting-scope.ts` runs in CI and fails a change to scripting code that moves a scenario's feature snapshot without a declared change, or touches files outside its allowlist.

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

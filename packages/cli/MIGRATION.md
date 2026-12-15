# Moving a family off yargs

Temporary guide for the migration on `effect-entry`. Deleted once every family has moved.

## The end state

- No yargs, no `prompts`, no `ora`. Nothing in a family imports `defineCommand`, `defineNamespace`, `defineToolCommand`, `yargs`, or `prompts`/`spinner`/`confirm`/`confirmTyped` from `core/ui.ts`.
- A family is `src/commands/<family>/family.ts` exporting `family`: a `Group` from `src/root/tree.ts` (or one `NativeLeaf` for a top-level command such as `whoami`). Its entry in `src/root/families.ts` uses `tree: () => import("@/commands/<family>/family.ts").then((m) => m.family)` and has no `load` or `native`.
- **A command that is one API call is generated**, not written. **A command with real logic** (several calls, local files, a wizard, a subprocess, an SDK) **is hand-written on Effect**.

## Generated commands

1. Add `packages/cli/catalogue/overlay/<family>.ts` (one file per family; never edit another family's). Its default export is an `Overlay` (`catalogue/overlay/types.ts`), or an array of them when the family uses more than one API. `api` is `core`, `compute`, `magic-containers` or `database`.
2. Name each operation: `commands: { OperationId: "<family> <group> <leaf>" }`. Give each command its human side in `dx` by path: `describe`, `positional`, `aliases`, `ask`, `pick` (with `pickSources`), `confirm`, `spinner`, `success`, `examples`, `columns`. Default fields per response model go in `views`.
3. Run `bun run catalogue:generate` (from the repo root). It fails with a list when a name does not fit the spec. Never edit `src/generated/`.
4. Generated leaves are mounted into the family's tree by path automatically (`withCatalogue`); a hand-written leaf of the same path wins. Delete the hand-written file the generated command replaces.

Specs: `packages/openapi-client/specs/{core,compute}.json` and `packages/cli/catalogue/specs/{magic-containers,database}.json` (the database client is v3; the old commands use v2).

The runner (`src/catalogue/command.ts`) gives every generated command: positional path params, flags for query and scalar body fields, enum names, `--dry-run`, `--fields`, `--full`, `--force` on destructive or confirmed commands, Prompt-based asks and pickers, a spinner, table or key-value text output, and JSON output.

## Hand-written commands

Worked example: `src/commands/whoami.ts`. Larger examples: `src/commands/scripts/stats.ts` (+ `stats.cli.ts`) and `src/catalogue/command.ts`.

```ts
const commands = effectCommands({ layer: withClients, errors: { ...sharedErrors, MyFailure: (f) => ({ message: "..." }) } });

export const fooLeaf = toLeaf(
  commands.native<Args>()({ command: "foo [id]", describe, examples, prepare, program, render, json, errors: {} }),
  { positionals: { id: positional.number("id", "...") }, flags: { force: flag.boolean("force", "...", { alias: "f" }) } },
);
```

- `effectCommands`, `nativeFlow`, `Declined`: `@/core/effect/define-effect-command.ts`. Use `native()` for prepare/program/render, `nativeFlow()` for a program that interleaves prompts and output itself.
- `toLeaf`: `@/root/native.ts`. Specs: `flag`, `positional`, `list` from `@/core/cli-spec/spec.ts`. The keys of `positionals`/`flags` are what the handler reads; the first name is the flag (`--dry-run` read as key `dryRun` if you name the key that).
- Layers: `withClients(args)` from `@/catalogue/clients.ts` when the command calls the API through `call()`, otherwise `edgeLayer` from `@/core/effect/layer.ts`.
- API calls: `call("<id>", { path, query, body })` from `@/catalogue/operation.ts`. An operation with a command is callable by its dotted path (`dns.zone.list`); one without a command is listed under `calls: { OperationId: "dns.zone.import" }` in your overlay.
- APIs with no Effect client (Stream, Shield, Origin Errors, Database v2, `/user`): keep `@bunny.net/openapi-client` with `clientOptions`, inside `fromLegacy(async () => ...)` from `@/core/effect/legacy.ts`. Same for SDKs (`@bunny.net/storage-sdk`, `@bunny.net/sandbox`, `@bunny.net/stream-import`, `@bunny.net/database-shell`) and subprocesses. A thrown `UserError` becomes a `LegacyFailure`, worded by `sharedErrors`.
- Terminal: the `Prompt` service (`select`, `multiselect`, `text`, `password`, `confirm`, `gate`, `typedGate`, `offer`) from `@/core/effect/prompt.ts`; `requireConfirmable` and `gateUnlessForced` from `@/core/effect/confirm.ts`; `Progress.step(label)(effect)` from `@bunny.net/effect-kit`; the `Output` service (`log`, `dim`, `success`, ...) from `@/core/effect/output.ts`; `Interactivity.canPrompt(output)`. Formatting stays `formatTable` / `formatKeyValue` from `@/core/format.ts`.
- A group: `group(describe, { list: () => import("./list.ts").then((m) => m.listLeaf), zone: group(...) }, { aliases: ["zones"] })` from `@/root/tree.ts`. Leaf aliases live on the leaf (`aliases` in its definition). A group that ran a default command when called bare uses `default`.

## Keep

Flag and positional names, aliases, JSON output keys, exit codes and messages, as far as the new pieces allow. Help layout may change. Say in your report anything a script or a person would notice.

## Rules while several families move at once

- Touch only `src/commands/<your families>/**`, `catalogue/overlay/<your family>.ts`, your family's lines in `src/root/families.ts` (re-read the file right before editing it; edit only your entry), your family's tests, and at the very end your family's section of `packages/cli/README.md` (re-read right before editing).
- Do not edit `src/core/**`, `src/root/**` (apart from your entry), `src/catalogue/**`, `scripts/**`, the snapshot harness, or another family. If you need a shared change, write a small helper in your family's folder, or describe the change in your report.
- Type errors and test failures elsewhere belong to someone else. Check yours only: `bunx tsc --noEmit -p packages/cli 2>&1 | grep 'commands/<family>\|overlay/<family>'` and `bun test packages/cli/src/commands/<family>`.
- Tests are welcome: update the family's tests to the new code, delete tests of deleted files, add tests where behaviour is non-obvious. Verify by running the CLI too: `bun packages/cli/src/index.ts <family> ... --help`, `--dry-run`, `-o json`.
- Do not commit, push, stash, switch branches, or run `bun install`/`bun add`. Ask in your report if a dependency is needed.
- House rules: Bun, `@/` imports, one-line comments, no em-dashes, no third-party tool names, no Vercel.

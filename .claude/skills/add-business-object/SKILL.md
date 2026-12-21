---
name: add-business-object
description: Add or extend a bunny business object - a command spanning several API calls or resources (like sites, storage zones with their pull zone, scripts init/deploy), an action that uses this machine (git, programs, files, browser, waiting), or a bunny.jsonc deploy section. Use when a feature can't be expressed as overlay data on one generated command, or when working in packages/domain/src/<object>/.
---

# Add a business object

A business object is declared as data in the overlay and gets a folder in `packages/domain/src/` for what data can't say. The CLI command, MCP tool, prompts, dry run, output contract and reference docs all come from the declaration.

First check it isn't simpler: a group of switches and values on one resource is a `settings` entry (see `overlay-change`), with no domain code at all.

## Read first

- `docs/architecture.md`: "Business objects: modelled", "Data or handler" (in "The IR"), "Local effects" if it touches this machine, "Deploy" if it gets a `bunny.jsonc` section, and "Adding a business object" (the step list this skill follows).
- An existing object to copy: `packages/domain/src/pullzones/` or `databases/` for a small one; `sites/` for a composite one; `scripts/usecases/init.ts` for an action using local tools.
- The overlay declaration next to it in `generator/overlay/<product>.ts` (`objects`).

## Steps

1. **Declare it** in `objects` in the owning product's overlay file: path, id brand, `invariants`, and each action's fields, questions, rules, `env`, `secrets`, `replaces`, `needs`, handler and output names. Use data wherever the "Data or handler" table allows; name a handler only for what data can't say, with a comment saying why. Import a field another object already declares; don't copy it.
2. **Run `pnpm generate`.** It checks the declaration and writes the action's input Schema and type into `packages/domain/src/generated/inputs.ts`.
3. **Create the folder** `packages/domain/src/<name>/`:
   - `model.ts`: the Effect Schema with branded ids and invariants (the IR's by name, via `kernel/input`'s `rules`). Pure functions only.
   - `mapping.ts`: API answers in, the object's encoded form out. The only file that knows wire shapes.
   - `usecases.ts`: reads and changes through the `Api` port (`read("things.get", { params: { id } })` is typed), plus only the local ports the action's `needs` open. Independent reads run concurrently. Stopping part-way fails with `Incomplete`, saying what exists. No printing, prompting, Node, `fetch` or `fs`.
   - `index.ts`: export `handlers` typed by the generated Schemas, then add them to `mergeHandlers` in `packages/domain/src/index.ts`.
4. **Wait with `waitFor`** (`kernel/wait.ts`), never a loop of your own. A new kind of local effect is a new port; read "Local effects" before adding one.
5. **Test** over `apiInMemory` (and `filesInMemory`, the ports' in-memory adapters, `instantClock`): one test per invariant and one happy path with an inline snapshot. An action using this machine also gets a scenario with the CLI harness's fake `machine`, including its `--dry-run` plan. If it must not be an MCP tool, assert that in `packages/mcp/src/tools.test.ts`.
6. **`pnpm check`**, then try it: `pnpm bunny <path> <action> --dry-run`.

## Guardrails

- `boundaries.test.ts` enforces the layer import rules; if it fails, move the code, don't loosen the test.
- A handler is the use case applied to decoded input: no parsing, no casting ids, no re-reading input.
- Anything with a secret field is never an MCP tool. Anything needing a capability outside `REMOTE_CAPABILITIES` is CLI only. That's by design.
- User-visible: add a changeset, and update `docs/products.md` (the product's section) and `docs/status.md` if it closes a gap.

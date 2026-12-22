---
name: overlay-change
description: Change how a generated bunny command looks or behaves through its product's overlay file - naming an operation, hiding one, default columns (views), prompts, name-for-id lookups, agent tools, destructive/idempotent marks, flag renames, settings groups, bodyFields, or a spec-bug workaround. Use when editing generator/overlay/<product>.ts, when pnpm generate fails with a naming, flag-clash or field error, or when asked to add/rename/hide a CLI command or MCP tool.
---

# Overlay change

Most changes to generated commands are data in one file: `generator/overlay/<product>.ts`. No handler code.

## Steps

1. **Find the product file.** Map the command's group to its overlay file (`dns.ts`, `cdn.ts` for pull zones and purge, `storage.ts`, `scripts.ts`, `database.ts`, `stream.ts`, `apps.ts`, `sandbox.ts`, `account.ts`, `sites.ts`). The operation's tag is mapped in that file's `groups`. Find a command id with `pnpm bunny schema <command words>` or by searching `packages/ir/src/generated/ir.json`.
2. **Find the recipe.** Read the matching section of `docs/overlay.md`. The exact key shape, with comments, is in `generator/overlay/types.ts`. Copy the style of existing entries in the same file.
3. **Edit only that file** (and its `generator/overlay/content/<product>/` folder for tables or templates). Keep comments explaining *why* an entry exists, as the existing entries do, especially for `hidden`, `destructive`, `idempotent` and spec workarounds.
4. **Run `pnpm generate`.** If it fails, its message names the problem and the file. Fix the data; never edit generated output to make it pass.
5. **Try it**: `pnpm bunny <command> --help`, then the command itself with `--dry-run` for writes.
6. **Run `pnpm check`.** Overlay data alone needs no new test (`every-command.test.ts` covers help; the generator checks names against the spec).
7. **Commit the overlay change with everything `pnpm generate` rewrote** (`ir.json`, generated TypeScript, `docs/reference/`).

## Conventions to keep

- Command names read `<group> <resource> <verb>`: plural resources, short verbs (`list`, `get`, `create`, `update`, `delete`, `add`/`remove` for attached things), no word the group already says. Where the v0.x CLI has the same operation, use its words. MCP tool names (`bunny_` + path with `_`) must fit in 64 characters.
- Flags are derived by one rule (`generator/naming.ts`). Don't special-case one command's flag; rename only on a clash, via `flags`.
- A POST goes in `idempotent` only if sending it twice is harmless. Anything that creates, appends, rotates or sends stays out.
- A spec bug gets an overlay workaround *and* a note to report it upstream to the owning team. Tell the user which team.

If the change needs more than one API call or spans resources, it isn't an overlay change: use the `add-business-object` skill.

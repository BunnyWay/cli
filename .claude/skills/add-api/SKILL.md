---
name: add-api
description: Add a whole new bunny.net product API (a new OpenAPI spec) to the generator, or refresh pinned specs and handle what breaks. Use when asked to support another product's API, pin or fetch a spec, add an entry to SPECS, or when pnpm generate --fetch surfaces new operations, drift or lint errors.
---

# Add an API

Each product's API is one pinned spec in `specs/<name>.json`, one entry in `SPECS` (`generator/specs.ts`) and one overlay file. Follow "Adding an API" in `docs/architecture.md`; the summary:

1. **Pin the spec** to `specs/<name>.json` and add it to the source table in `docs/spec-procedure.md`. Never hand-edit a spec. A hand-cut fragment (endpoints public but missing from the published spec) is a last resort: see "When the spec is wrong" in `docs/overlay.md`.
2. **Add it to `SPECS`.** With a published `@bunny.net/api-client-effect-v4-<name>` client, give its package and service; without one, leave `generated` out and the generic executor runs it (`catalogue/generic.ts`).
3. **Lint**: add it to `PINNED` in `scripts/lint-specs.ts`, run `pnpm lint:specs`. Errors the owning team must fix go in the baseline with `--update-baseline`; tell the user which team and what.
4. **Create `generator/overlay/<name>.ts`** (`export const overlay: ProductOverlay = { … }`) with a header naming the owning team and spec. Add it to `products` in `generator/overlay/index.ts` and give it a line in `.github/CODEOWNERS`. Map tags in `groups`, name every operation in `commands` (or list in `unnamed` to buy time), hide what isn't for managing anything, add `views` for the main models, mark secret fields. Join path params that name another spec's resource with `idAliases`.
5. **`pnpm generate`** and fix what it reports (flag clashes go in `flags`). Then run a read-only command against the real API; drift is fixed in the overlay (`undeclaredNulls`, `undeclaredSecretFields`, `undeclaredBodies`) and reported upstream.
6. **One scenario per new building block** in `packages/cli/src/scenarios.test.ts`; commands built like existing ones need none. Consider recording contract tests (`docs/contract-tests.md`).
7. **`pnpm check`**, update `docs/status.md` ("Coverage"), and add a changeset.

For a per-resource key (like Stream's library key), see `resourceKeys` in "Adding an API".

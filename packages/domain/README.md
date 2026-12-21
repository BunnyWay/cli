# @bunny.net/domain

Business objects: what people reason about across several API resources. An Edge Script with its pull zone, hostnames, secrets and live release, its code deployed, a new project started from a template, and its variables to and from `.env`. A storage zone and the pull zone serving it, and its files. A site. A Magic Containers app with its containers, endpoints and regions, its environment variables, and an image built, pushed and rolled out. A library's token security.

Each object is declared as data in `generator/overlay/` (fields, questions, rules, env, secrets, its `deploy` block) and gets a folder here for what data can't say:

| File          | Concern                                                                      |
| ------------- | ---------------------------------------------------------------------------- |
| `model.ts`    | The object as an Effect Schema, with its invariants. Pure functions over it. |
| `mapping.ts`  | Resource answers in, the object out. The only file that knows wire shapes.   |
| `usecases.ts` | Read and change it through the ports. No printing or prompting.              |
| `index.ts`    | The handlers the IR names, typed by the generated input Schemas.             |

A layer too big for one file is a folder of that name instead, a file per concern (`imports/usecases/`, `sites/usecases/`), held to the same rules.

`kernel/` holds what every object shares: building objects from the IR (`from-ir.ts`), discovery (`discovery.ts`: generated commands and actions as one list for the CLI tree, `bunny search` and `schema`, and MCP), the deploy engine (`deploy/`, `refs.ts`), input rules, ids and `Incomplete`. `generated/inputs.ts` is written by `pnpm generate`.

`kernel/ports/` is this machine, beside `Api` and `Files` from the catalogue: `Process`, `Git` (reading a repository, cloning a template, `init`), `Browser`, `Probe`, `Workspace` (the working directory's files while an action runs), `Sql` and `Web` (HTTP APIs outside the catalogue), each with a planning adapter for dry runs and a test adapter, and `Progress` for what a wait reports. `gitOverProcess`, `probeHttp` and `webHttp` are live adapters that need no Node; the rest are in `@bunny.net/cli`. `kernel/wait.ts` is `waitFor` (poll, backoff, timeout, progress, dry runs), and `kernel/testing.ts` the `instantClock` tests run it on. A use case reaches only the local ports its action's `needs` open. See "Local effects" in [docs/architecture.md](../../docs/architecture.md#local-effects).

`boundaries.test.ts` enforces the import rules. The full guide, including how to add an object, is in [docs/architecture.md](../../docs/architecture.md#business-objects-modelled).

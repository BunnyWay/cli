# @bunny.net/cli

The `bunny` binary. It mounts every generated command and business-object action from the IR, and owns what's local to a terminal: flags, prompts, output, files.

| File                            | Holds                                                                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cli.ts`                        | The command tree, built from the IR, and the stages each command runs                                                                                                                                |
| `objects.ts`, `object-local.ts` | Business-object actions: questions, local files and directories read, files written (`writes`), `.env` offers, links                                                                                 |
| `output.ts`                     | Text or JSON, the error document, exit codes                                                                                                                                                         |
| `confirm.ts`, `prompts.ts`      | Asking before destructive commands, and asking for missing input                                                                                                                                     |
| `credentials.ts`                | `--api-key`, `BUNNYNET_API_KEY`, then profiles from `~/.config/bunnynet.json`                                                                                                                        |
| `config-file.ts`                | That file, shared with the current CLI: read, written safely (`0600`), keys masked                                                                                                                   |
| `account.ts`, `login.ts`        | `login` (the browser's loopback flow through the `Browser` port, or a pasted key), `logout`, `whoami`, `config`                                                                                      |
| `raw.ts`, `body.ts`             | `bunny api <method> <path>`: a raw request on the generated commands' runtime, credential and `--verbose`; writes gated, `--dry-run` prints it. Not in MCP                                           |
| `browse.ts`                     | `bunny open` and `bunny docs`: the dashboard and docs for what `bunny.jsonc` links or what's named, through the `Browser` port, or printed                                                           |
| `deploy.ts`                     | `bunny deploy`: config in, plan, confirm, apply, ids written back                                                                                                                                    |
| `local.ts`                      | The live adapters for this machine: programs (credentials withheld), the browser, the working directory (`workspaceLive`, the safe writer), progress on stderr; the planning ones for `--dry-run`    |
| `mcp.ts`                        | `bunny mcp` over stdio or Node HTTP                                                                                                                                                                  |
| `testing/harness.ts`            | `runCli`: the whole CLI in-process against a fake API that only answers paths in the spec, a fake machine (git and the templates a clone copies, the edge, programs, a browser) and an instant clock |

Releases are built from here: `scripts/build.ts` bundles `src/bin.ts` into `dist/bunny.mjs` and compiles binaries from it, `scripts/stage.ts` lays out the npm packages, and `bin/bunny.cjs` is the `bunny` npm installs, which runs this platform's binary or the bundle. See [docs/releasing.md](../../docs/releasing.md#releasing).

`every-command.test.ts` runs `--help` for every mounted command; `scenarios.test.ts` covers one scenario per building block; `scripts.scenarios.test.ts` (`scripts deploy`, `init`, `env`) and `interface.scenarios.test.ts` (`api`, `open`, `docs`) run the commands on the fake machine. See [docs/architecture.md](../../docs/architecture.md#interfaces-generic).

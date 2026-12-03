# Snapshots for `bunny scripts`

These tests pin what `bunny scripts` does today, so that its rewrite onto Effect can be checked against it. They also pin a few commands outside `bunny scripts` that share code with it, to show the rewrite leaves them alone.

Nothing here reaches the network or the machine: commands run against a fake API on a loopback socket, in a throwaway directory, with an environment built from nothing.

## Layout

| Path             | Holds                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `scenarios/`     | The scenario table: every invocation that is pinned, and what it pins                           |
| `__snapshots__/` | Two snapshots per scenario, written by a run and reviewed by a person                           |
| `harness/`       | The two harnesses, the sandbox, the network guard and the snapshot format                       |
| `targets/`       | The JSON documents the rewrite must print, their schemas and the mapping from today's documents |
| `conformance/`   | The tools that tie the fake API to recordings of the real one; see its own `README.md`          |

The fake API itself is in the scripting package, `packages/scripting/src/testing/fake-api/`: that package's contracts run against the same handler.

## Two snapshots per scenario

- `<id>.feature.snap` is what must hold across the rewrite: the writes sent, in order, with their bodies; the set of reads; the processes started; the files left on disk and their modes; the exit code; the parsed JSON document. It changes only under a declared change, named by its D-number in the scenario and in the snapshot's header (the list is below).
- `<id>.presentation.snap` is the text on stdout and stderr. It may change. Every changed line is read in the pull request.

`scripts/check-scripting-scope.ts` fails a pull request that changes a feature snapshot whose scenario declares no change. It reads no further than that: a scenario that declares any number is open to it, so the diff of a declared scenario is read by a person.

### Declared changes

A declared change is a difference in what a command does that the owner accepted (two rows, D20 and D28, are differences in a scenario and not in a command, and say so). Each has a number, and this table defines the ones the scenarios declare or mention:

| Number | What changes                                                                                                                                                                                                                                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1     | The JSON documents of `list`, `show`, `stats`, `deployments list`, `domains list`, `create`, `init` and `docs`                                                                                                                                                                                                                                            |
| D2     | Error wording: one table of messages for the family; a missing script reads `Edge Script <id> not found.`                                                                                                                                                                                                                                                 |
| D3     | `link --output json` prints pretty JSON (the parsed document is unchanged)                                                                                                                                                                                                                                                                                |
| D4     | No prompt under `--output json`: a missing value fails with a hint naming what to pass, and a confirmation requires `--force`                                                                                                                                                                                                                             |
| D5     | `env remove <name> --output json` on a script with nothing to remove prints `{ "removed": false }`                                                                                                                                                                                                                                                        |
| D6     | `deployments list --limit <n>` refuses `0`, a negative and a fraction before any request                                                                                                                                                                                                                                                                  |
| D7     | A pull zone whose hostnames cannot be read gives a warning on stderr, in every format                                                                                                                                                                                                                                                                     |
| D9     | `show` in text mode prints `Last Modified` formatted like the family's other dates                                                                                                                                                                                                                                                                        |
| D10    | `stats --from` and `--to` accept ISO 8601 and are sent as UTC instants                                                                                                                                                                                                                                                                                    |
| D11    | `init --install` is a new flag: a custom template's dependencies are installed without the question; `--no-install` means `--skip-install`                                                                                                                                                                                                                |
| D12    | Processes started by `init`, and the browser opener of `create`, `init` and `docs`, do not receive the CLI's credentials                                                                                                                                                                                                                                  |
| D13    | A link or a template cannot make a command write outside the project                                                                                                                                                                                                                                                                                      |
| D14    | Withdrawn by the owner on 2026-11-24: `domains add` says nothing when a successful add is answered with a status the spec does not declare, as before                                                                                                                                                                                                     |
| D15    | In text mode a date the API sends without a zone is read as UTC and shown in local time                                                                                                                                                                                                                                                                   |
| D16    | An answer that does not decode fails the command                                                                                                                                                                                                                                                                                                          |
| D17    | An id that is not a positive whole number is refused before any request                                                                                                                                                                                                                                                                                   |
| D19    | An answer sent as JSON that does not parse is an error quoting none of it, exit 1                                                                                                                                                                                                                                                                         |
| D20    | Not a change of the CLI: the fake API's answer changed when it was aligned with a recording                                                                                                                                                                                                                                                               |
| D21    | A correction: a moved command keeps the `field` of the API's error body on a missing script                                                                                                                                                                                                                                                               |
| D22    | Cancelling either picker of a push (which variables, which are secrets), in `env push` or `env set --from-file`, prints `Cancelled.`, exits 1 and pushes nothing                                                                                                                                                                                          |
| D23    | `deployments publish` stops its search for a release after fifty thousand deployments and says it did not finish, where it read for as long as the API said there was more                                                                                                                                                                                |
| D24    | `deployments publish` answers `Release <n> not found` for a number no release can have (zero, a negative, a fraction) without searching the history                                                                                                                                                                                                       |
| D25    | A result that exits 1 (`domains add --output json` without its certificate) ends the command the ordinary way: same stdout and exit code, and the update notice may follow                                                                                                                                                                                |
| D26    | The wait for DNS and a certificate stops at once on a failure waiting cannot fix: a rejected key, an answer in an unexpected form, a hostname or pull zone that is gone                                                                                                                                                                                   |
| D27    | A custom domain that was added, and whose pull zone could not be read afterwards, is said as that by `domains add` (a hint) and by `create` (its warning and `customDomainError`)                                                                                                                                                                         |
| D28    | No change a user can see: a scenario's scripted answer to a pick is the question's new value. The type question's values are the kinds' words, where they were the API's numbers (`create/type-asked`; `init`'s three wizard scenarios), and the template question's are the templates' names, where they were objects (owner, 2026-11-26, for the first) |

D20 and D28 are the exceptions in kind: the scenario's recording moves and no command's behaviour does. D28 is a scenario's scripted answer to a pick: the owner said on 2026-11-26 that `create/type-asked`'s may change, and `init`'s three wizard scenarios follow the same reading, which the owner has not been asked about separately. For D20, the owner has not ruled on it as a rule; the owner ruled on two alignments made under it, by having the targets they touched updated: the fake's creation of a script on 2026-11-24 (twelve targets), and its seeded scripts on 2026-11-25 (six), and on a third by accepting the one snapshot outside `bunny scripts` it moved: the fake's pull-zone answers on 2026-11-25, after the staging recording of the `pullzone` session (no target moved; two feature snapshots, `domains-add/ssl-refused-json` and `domains-ssl/refused-json`). In that third one two of the values that moved are not held by the fixture, and the fake's copies were written from the raw capture by hand: the sentence a refused certificate prints (it names the domain, so the sanitiser replaces it), and the `field` of that refusal, `hostname` (one word is never kept, so `domains-ssl/refused-json`'s only moved value rests on that reading). The code `pullZone.not_found` is by hand for the same kind of reason. D20 fits a scenario when no file a command runs is in the change and the fake's new answer is tied to a recording. `reviewer/cli.md` holds the rulings, with their reasons. D11 and D12 belong to `init`, which moved in slice D of Phase 4, and D12 to the browser opener of `create` and of `docs` too; D14 was withdrawn by the owner on 2026-11-24, before `domains add` moved: its row stays to say so, and no scenario declares it. That file does not name them by number, and the row above is what the scenarios are held to.

## Two harnesses

A scenario runs in one of them.

- **`spawned`** starts the CLI from source as a process. A process started this way has no terminal, so every prompt is refused: this harness pins exit codes, stdout against stderr, help text, configuration and the behaviour without a terminal. A preloaded guard refuses any connection that is not to the loopback address and logs the attempt.
- **`in-process`** runs the CLI's parser inside the test process, with a stubbed terminal and injected prompt answers. It is the only place a picker, a wizard or a confirmation can be pinned.

The in-process harness has rules, each from a failure that was measured:

- The harness stands in for the `prompts` library during a run. Each prompt that opens is recorded: which ones in the feature snapshot, their choices and defaults in the presentation snapshot. Every answer must be consumed, a prompt with no answer fails the scenario, and an answer to a pick must be one of the choices offered.
- No scenario relies on a refused prompt: `core/ui.ts` warns once per process and destroys stdin. That path belongs in the spawned harness.
- Setting `process.env` does not change three things, so the harness handles each. The time zone follows only the first change of `TZ`, so it is pinned once per process. `os.homedir()` ignores `HOME`, so `node:os` is replaced and the CLI never reads your own profile. `Bun.spawn` gives a child the environment the test process started with, so it is replaced: a child is a stub from the sandbox, or it does not start.
- `process.exit` is stubbed, and nothing the command does after calling it is recorded.
- A fresh parser is built for every run, because yargs keeps state on its instance.
- A run that times out may still be running, so no in-process scenario runs after it.

In a JSON error document the keys, `status`, `field` and `validationErrors` are features. The wording of `error` and `hint` is presentation: the feature snapshot shows `<wording>` in their place. Two consequences. A hint that names the wrong flag passes the scope check, so a pull request that adds a hint states the flag it names. And `customDomainError`, `sslError` and the `reason` of a push are not masked: rewording one of them moves a feature snapshot and needs a declared change.

A prompt's message is in the feature snapshot all the same. It is how the snapshot says which prompt opened, and "this command asks nothing here" is a feature. Rewording a prompt therefore needs a declared change.

The harness replaces `prompts` and `node:os` for the whole test process, and pins its time zone, from the moment `harness/run.ts` is loaded. Outside a run the replacements pass through to the real ones, and the full suite is the check that no other test file notices.

## What is not covered

- **Waiting for DNS.** `domains add --wait`, or its offer to wait accepted, asks real resolvers through functions the guard does not see. No scenario enters the wait; it is tested under a scripted resolver and a test clock in `src/commands/scripts/domains/flow.test.ts` and `add.test.ts`. The Bunny DNS offer is entered by the `domains add` scenarios at a terminal: its nameserver lookups are refused by the guard and listed in the feature snapshot, and each scenario declines the wait. The `create` and `init` scenarios that give a custom domain at a terminal enter it the same way (`create/domain-typed-wait-declined` and `create/domain-at-terminal-wait-declined`, `init/deploy-domain-wait-declined`), each declining the wait.
- **A failed `git clone`.** Git's wording differs by version.
- **The message of an unexpected error under `--output json`.** It is the JavaScript engine's and differs by Bun version. The text form, which is fixed, is pinned.
- **The `./tpl` template shorthand**, which becomes a GitHub URL today.
- **`sites domains` beyond its help.** A site's state lives in a storage zone on another host, which the fake does not serve.

Each scenario file repeats what it leaves out, and why.

## What is still open

This is the harness half of what must exist before any command is rewritten. The other half needs recordings of the real API, described in `conformance/README.md`, and is not done:

- The fake API answers the Compute routes as the script session recorded on production on 2026-11-23 did (`conformance/fixtures/script.json`; the same session on staging, 2026-11-18, gave the same findings), and the conformance test fails on any difference. Since 2026-11-24 the creation of a script with a pull zone and the read of a pull zone are tied as well, to the `creation` session, recorded on staging and then on production that day (`conformance/fixtures/creation.json` is production's). Since 2026-11-25 the three hostname writes, the certificate request and `GET /dnszone` are tied too, to the `pullzone` session recorded on staging and then production that day without `--issue` (`conformance/fixtures/pullzone.json`, which is production's: the owner ran the session there the same day and it answered the same). No route the commands call is written from the OpenAPI spec any more; the test prints the list on every run. What a certificate changes is recorded nowhere: no run with `--issue` has been made.
- What the script session settles is settled: date formats, the status and body of each write, error bodies, name rules (`conformance/fixtures/script.findings.txt`). Paging of a long release history is not, and of pull zones and hostnames only this is: what a script created with a pull zone reports, and what that zone's read answers (`conformance/fixtures/creation.findings.txt`). Since 2026-11-25, on staging and on production alike: adding a hostname and adding it again, removing it and removing it again, Force SSL off, the refusal of Force SSL on for a hostname without a certificate, the refusal of a certificate for a domain that points nowhere, and the API's 500 for an invalid hostname (`conformance/fixtures/pullzone.findings.txt`). A granted certificate, a zone read with one, and Force SSL turned on are not.
- A command migrates when the routes it calls are recorded. `env list` (2026-11-16) and `list`, `show`, `stats` and `deployments list` (2026-11-18) moved before any recording, by the owner's exception, checked against the fake API only. `link`, `delete`, `env pull` and `env remove` moved on 2026-11-23, after the production recording. `env set` and `env push` moved on 2026-11-23 too, once compute 1.3 read the API's empty 204 on the update of a variable or a secret; `deploy` and `deployments publish` moved on 2026-11-23 as well. The "live at" lines that both commands print come from a pull-zone read, which no session had recorded then; since 2026-11-24 the `creation` session records one, for a zone a script creation made. `create`, `init` and `scripts domains` waited for the pull-zone session, recorded on staging and on production on 2026-11-25, and moved after it (Phase 4, 2026-11-25 to 2026-11-27). The first five were held from release until the real API was shown to answer in a form they decode, on these routes:

  | Command            | Routes                                                                                                       |
  | ------------------ | ------------------------------------------------------------------------------------------------------------ |
  | `env list`         | `GET /compute/script`, `GET /compute/script/{id}`, `GET /compute/script/{id}/secrets`                        |
  | `list`             | `GET /compute/script`                                                                                        |
  | `show`             | `GET /compute/script`, `GET /compute/script/{id}`, `GET /pullzone/{id}`                                      |
  | `stats`            | `GET /compute/script`, `GET /compute/script/{id}`, `GET /compute/script/{id}/statistics`                     |
  | `deployments list` | `GET /compute/script`, `GET /compute/script/{id}`, `GET /compute/script/{id}/releases`, `GET /pullzone/{id}` |

  On 2026-11-23 the production recording showed that the five Compute routes decode: the adapters read every read answer of the session, the listing of a real account among them: scripts of both kinds, with and without a linked pull zone, released and never released, some tied to a repository by id. No answer carried the nested `Integration` object, so that part is still read from the fake alone. `GET /pullzone/{id}` was not recorded on production then (it is since 2026-11-24, by the `creation` session, for a zone a script creation made); the owner ran `show` and `deployments list` from source against production instead, and both read their pull zones. The hold was lifted that day. `GET /compute/script` is the picker's listing, for the commands that have one.

- Two things about these commands are known from the recordings (staging, 2026-11-18, and production, 2026-11-23): a script that was never released carries `CurrentReleaseId: -1`, which the fake now sends, and a date arrives without a zone and means UTC. That a date may arrive as the zero date is what the fake's seeded scripts hold, not something recorded: it was not seen. `conformance/README.md` lists what the seeded account holds beyond the recording.
- An API that cannot be reached at all has no scenario.

## Running

```sh
bun test packages/cli/test/snapshots
```

To record a new scenario, or a change you have declared:

```sh
UPDATE_SNAPSHOTS=1 bun test packages/cli/test/snapshots/snapshots.test.ts
```

Read the diff of `__snapshots__/` before committing it. A snapshot regenerated to make the suite green, with no declared change behind it, has stopped being evidence.

The files under `targets/__snapshots__/` are different: they are the documents the rewrite must reach, written before the code. They are never regenerated, and the scope check fails on any change to one. Twice they were edited by hand on the owner's ruling, in hostname values only, because the fake API had a script's hostnames in a form the API does not send: twelve on 2026-11-24 (a created script), six on 2026-11-25 (the seeded scripts). `reviewer/cli.md` has the rulings. One was removed, on the owner's word of 2026-11-27: `create/through-symlink`, a success document for a run that ends in an error since `.bunny` leading out of the project is refused, so no run could reach it.

`targets/targets.test.ts` keeps two lists for them. `REACHED` names the scenarios whose command has moved and whose snapshot document now equals its target; the test fails if one stops equalling it, and an entry never leaves the list. `NO_TARGET` names the scenarios that print a redefined document and have no target, each with its reason: they were added after the targets were frozen, with their command or when the fake API was aligned with a recording. One is older than the targets: `docs/json`, whose command printed no document until it moved. Every document a moved command prints is held to its schema, target or not. `targets/fixtures/show-before.json` is the document `show` printed before it moved; the tests of the reference mapping run on it, now that no snapshot holds an old `show` document.

## Adding a scenario

Add it to the file of its command under `scenarios/`, say in `pins` what it holds, and list in `declared` the changes that will alter its feature snapshot. Use `spawned(...)` unless the scenario needs a terminal. Keys are named by label (`{KEY:flag}`), never written out, so no snapshot holds one.

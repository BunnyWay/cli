# Using the CLI

How the `bunny` CLI behaves from a user's point of view: what the commands look like, what every command does the same way, logging in, `bunny deploy` and enums. Run everything here from a checkout with `pnpm bunny`; an installed CLI is just `bunny`.

- [A tour](#a-tour)
- [How every command behaves](#how-every-command-behaves)
- [Logging in](#logging-in)
- [Deploy](#deploy)
- [Enums](#enums)

## A tour

```sh
pnpm install                           # Node 26 (.nvmrc), runs TypeScript directly
pnpm bunny login                       # in the browser; or --api-key <key>, or export BUNNYNET_API_KEY
pnpm bunny whoami                      # the key in use (masked), its profile and roles

pnpm bunny --help
pnpm bunny dns zones list --per-page 5
pnpm bunny dns records list example.com  # a zone by its domain, or its id
pnpm bunny dns records add example.com --type cname --name www --value my.b-cdn.net --dry-run
pnpm bunny pullzones list --fields Id,Name,Hostnames.Value
pnpm bunny pullzones get my-zone --full # by name or id; the whole 171-field response
pnpm bunny pullzones caching enable my-zone --smart-cache --stale-while-offline   # a settings group: switches
pnpm bunny pullzones caching set my-zone --max-age 86400 --dry-run                # and values, read back after
pnpm bunny pullzones logging status my-zone                                       # enums by name: {"format": "JSON", ...}
pnpm bunny storage zones create         # asks for what's missing, offers a pull zone and .env
pnpm bunny scripts status api           # the script, its hostnames, secrets and live release
pnpm bunny scripts init my-api --create # clone a template, install, git init, create and link the script
pnpm bunny scripts deploy dist/index.js # upload and publish (default: the entry bunny.jsonc links)
pnpm bunny scripts env pull             # the script's variables into .env (0600); push sends .env back
pnpm bunny scripts env set API_TOKEN s3cret --secret   # one at a time: set, remove, list; upper-cased, unless the script has it in another case
pnpm bunny sites deploy --build         # detect the framework, build, upload, publish
pnpm bunny sites deployments publish --previous --site docs   # roll back
pnpm bunny sites domains add www.example.com --site docs      # DNS waited for, free certificate, HTTPS forced
pnpm bunny sites ci init                # a GitHub Actions workflow that deploys on every push
pnpm bunny stream videos list my-library --all # Stream, with the library's own key, read using yours
pnpm bunny storage files upload --dir dist --to v2/ --zone assets   # the zone's password, read using your key
pnpm bunny storage files download img/ --out images --zone assets   # a folder, recursively
pnpm bunny apps list                    # Magic Containers
pnpm bunny apps show <app>              # an app, its containers, endpoints, regions and status
pnpm bunny apps env set DATABASE_URL postgres://… --app <app>
pnpm bunny apps deploy --app <app> --dry-run  # docker build and push, then roll out
pnpm bunny apps console --app <app> -- ls /app   # one command in a running container, its exit code
pnpm bunny registry list                # bunny.net's container registry (preview)
pnpm bunny api GET /pullzone?page=2     # a raw request, for what no command covers yet; writes ask first
pnpm bunny db shell my-db "SELECT * FROM users" --mode csv > users.csv   # or a .sql file, or SQL piped in
pnpm bunny db shell my-db .dump --mode default > backup.sql               # `db shell other-db backup.sql` restores it
pnpm bunny db shell                     # a SQL shell: history, saved views, .help; uses .env's BUNNY_DATABASE_URL if set
cat zone.json | pnpm bunny api POST /dnszone --force   # the body piped in, or --body -, or --file zone.json
pnpm bunny skills install               # an agent skill (AGENTS.md, .agents/skills) generated from these commands
pnpm bunny --completions zsh > ~/.zfunc/_bunny  # shell completions: bash, zsh, fish or sh
pnpm bunny open scripts                 # the dashboard at the linked script (--print just prints the URL)
pnpm bunny docs                         # the docs for what this project uses
pnpm bunny search purge cache           # find a command or business-object action by intent
pnpm bunny schema dns records add       # input schema plus default and available response fields
pnpm bunny schema sites create          # an action's input schema (its MCP tool's) and output
```

Results show a few default fields per resource (see "Controlling context" in [mcp.md](mcp.md#controlling-context)); `--fields` picks others, `--full` prints everything. Page-shaped lists take `--limit <n>` and `--all`.

**An id or a name.** Wherever a command takes the id of a DNS zone, pull zone, storage zone, Edge Script, video library or database, it takes its name too (a zone's domain): a number is an id, anything else is looked up in its list (`db_…` is a database id). An exact match wins, then a case-insensitive one if only one thing has it; several matches or none fail with what was found and how to list them. The lookup is a read, so it happens in `--dry-run` too. Left out in a project, an id is the one `bunny.jsonc` links (`bunny pullzones get` in a project with one pull zone), and in a terminal you're asked to pick one. MCP tools take names the same way, and their input schemas say so.

## How every command behaves

These come from one place (`packages/cli/src/output.ts`, `confirm.ts`, `credentials.ts`), so every generated command and business-object action gets them:

| How it ends                                  | Printed                                                                        | Exit |
| -------------------------------------------- | ------------------------------------------------------------------------------ | ---- |
| A result                                     | Text in a terminal (tables for lists); JSON when piped or with `--output json` | 0    |
| A declined confirmation                      | `Cancelled.`                                                                   | 0    |
| A failure (bad input, the API said no)       | Message and hint on stderr, or the JSON error document on stdout               | 1    |
| Unexpected (the API can't be reached, a bug) | The same                                                                       | 2    |
| Ctrl-C                                       | Nothing more, once cleanup has run                                             | 130  |

- **The error document** is always `{ error, hint, status, field, validationErrors }` (plus `completed` when a change stopped part-way), from the CLI and the MCP server alike. API failures come in five kinds (`ApiRejected`, `ApiDrift`, `ApiGarbled`, `ApiUnreachable`, `ApiInputRejected`), in `packages/catalogue/src/failures.ts`.
- **Destructive commands** (generated deletes, commands the overlay marks `destructive` like `storage reset-password`, actions like `tokens rotate`, `bunny deploy`) ask first. `--force` skips the question. With nobody to answer (piped, or `--output json`) they fail with "pass `--force`" and never assume yes. `stream import start` asks too, once it knows how many videos it would import, and needs `--force` in a script.
- **Credentials**, highest wins: `--api-key`, `BUNNYNET_API_KEY`, then the profile named by `--profile` (or `BUNNYNET_PROFILE`, else `default`). `BUNNYNET_API_URL` or a profile's `api_url` points at another host. `bunny deploy` also reads the key from the project's env file, before profiles.
- **`--verbose`** traces each request and response on stderr. Secret fields (`Password`, `ApiKey`, ...) and script code are withheld, and the key itself is never printed.
- **Retries and timeouts** (`packages/catalogue/src/resilience.ts`, so MCP and the Edge Script behave the same): a request that's safe to send twice (GET, HEAD, PUT, DELETE, and the POSTs the overlay marks `idempotent`, like `pullzones update`) is sent again after no answer, a timeout, 429, 502, 503 or 504, up to three times, with exponential backoff and jitter, never sooner than `Retry-After` (one over 30 seconds is the answer instead). A create is never sent twice. Each request has 60 seconds to answer: `--timeout <seconds>` or `BUNNYNET_TIMEOUT` changes it, 0 for no limit (a large upload). `--verbose` prints each retry: `↻ GET …/pullzone/1: answered 503, retry 1 of 3 in 412ms`.
- **Files** (`.env`, ids written to `bunny.jsonc`) are written atomically, never through a symlink out of the project, and a new `.env` is `0600`.

## Logging in

`bunny login` opens the dashboard in a browser, which hands a new key back to a server the CLI runs on `127.0.0.1` for that login (five minutes, a random `state`). Over SSH, in CI or a container it offers to take a pasted key instead, or prints the URL for an SSH port forward; `--api-key` skips the browser. The key is checked before it's saved, and a key bunny.net refuses is never saved. After a login at a terminal it asks once whether to install the agent skill for every project (`bunny skills install --global`); the answer is remembered in `~/.cache/bunnynet/skills-offered`, the v0.x CLI's marker, and a script or an agent is never asked. `--install-skill` and `--no-install-skill` decide without asking.

```sh
pnpm bunny login --profile staging     # profiles are chosen per run: --profile or BUNNYNET_PROFILE
pnpm bunny config init                 # no browser: paste a key (or --api-key), checked like login's
pnpm bunny config profile create ci --api-key $KEY
pnpm bunny config profile list         # keys masked
pnpm bunny config set api-url https://api.example.test --profile staging
pnpm bunny config show                 # the profile, key, API URL and file this run would use
pnpm bunny logout --profile staging    # logging out of the last profile asks first, or takes --force
```

Profiles live in `~/.config/bunnynet.json` (or `$XDG_CONFIG_HOME/bunnynet.json`), the current bunny CLI's file and format, so a profile saved by either CLI works in the other. Writes keep whatever else is in the file, are atomic, refuse a symlink leading out of the folder, and leave it `0600`. There's no saved "current profile": the two CLIs would disagree about which account a command acts on. The key is never printed (whoami shows `abcd…wxyz`) or traced by `--verbose`. The MCP server has no login tools; over stdio it uses the same key the CLI would, and remotely each request sends its own.

## Deploy

`bunny deploy` makes an account match `bunny.jsonc`: it creates what has no id yet, updates what differs, and writes new ids back into the file. [`examples/deploy`](../examples/deploy/bunny.jsonc) declares a storage zone, a pull zone serving it, an Edge Script with variables and secrets, a database and a staging environment:

```sh
cp examples/deploy/.env.example examples/deploy/.env   # STRIPE_KEY, and the key if you don't use a profile
pnpm bunny deploy --config examples/deploy/bunny.jsonc --dry-run   # the plan, then every request it would send
pnpm bunny deploy --config examples/deploy/bunny.jsonc             # asks first; --force skips the question
pnpm bunny deploy --config examples/deploy/bunny.jsonc --env staging
```

More examples, each with a README:

| Example                                                   | Shows                                                                                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [`examples/static-assets`](../examples/static-assets)     | A storage zone with replicas behind a pull zone on a custom domain, and a staging copy without replicas                 |
| [`examples/multi-container`](../examples/multi-container) | A Magic Containers app from two public images (nginx and Redis with its own command) in two regions, smaller in staging |
| [`examples/container-app`](../examples/container-app)     | A Node.js app built from its Dockerfile, using a Bunny Database with a read replica through variables deploy fills in   |

Paths in the file (the script's `entry`, a directory, the env file) are relative to it and stay inside its folder, links followed.

`${NAME}` and secrets are read from the env file and your environment, which wins. When the API key itself comes from the env file, only that file is read. The plan says which key it uses and names every variable it takes from your environment.

Run from the project's own folder, `bunny deploy` finds `bunny.jsonc` itself.

`bunny.jsonc` is also how a project points at what it uses. An entry with an `id` is the default for any command that takes one, so once a deploy has written the ids, `bunny scripts status` in the project shows its script without one, and so does a generated command whose only id is of that kind (`bunny pullzones get`, `bunny scripts releases list`). `bunny sites create` links the new site the same way, in a `sites` section deploy reads past. There's no `.bunny/` folder.

Each section is a business object, so deploy refuses the same things `bunny storage zones create` does, in the same words. How it plans and applies is in "Deploy" in [docs/architecture.md](architecture.md); the generated [deploy reference](reference/deploy.md) lists every key.

## Enums

The API uses integer enums (`"Type": 2`). Everywhere outside `--full`, names are the public form:

- Responses show names at any depth: `"Type": "CNAME"`, `EdgeRules[].ActionType: "ForceSSL"`. `--full` / `full: true` keeps the API's numbers.
- Inputs accept names anywhere in a request: flags (`--type cname`), query params (`--view lite`), and nested bodies (`{"Records": [{"Type": "CNAME"}]}`). Numbers still work.
- Matching ignores case, spaces, dashes and underscores, so `Pull Zone`, `pull-zone` and `PullZone` are the same.
- MCP input schemas list names only (`"enum": ["A", "AAAA", "CNAME", ...]`).
- A value the pinned spec doesn't list stays a number, so newer API values pass through.

The generator collects every enum path per response model and request body into the catalogue. A test round-trips every value of every enum (name in, number to the API, name back out).

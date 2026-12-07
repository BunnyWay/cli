# Edge Scripts Commands

All Edge Script commands live under `bunny scripts`. Most accept an optional `SCRIPT_ID`. When omitted, the ID is resolved in this order:

1. Explicit `SCRIPT_ID` — a trailing `[id]` positional on most commands, or the `--id` flag on `env set` / `env remove` (which already use positionals for the variable name/value)
2. `.bunny/script.json` manifest (written by `bunny scripts link`, `bunny scripts create`, or `bunny scripts init --deploy`)
3. Interactive prompt (suppressed in `--output json` mode — pass an ID or link the directory in CI)

`bunny scripts deploy` is the exception: when the nearest `bunny.jsonc` (working directory, then upward) has a `scripts` section, the script is `scripts.id` and the file `scripts.main`, an argument winning over each, and `.bunny/script.json` is not read. `bunny scripts deploy` with no argument then deploys what the file names; `bunny scripts deploy --id <id>` deploys `scripts.main` to another script. A single positional is always the file. An invalid or unreadable `bunny.jsonc` fails the deploy. A section with `scripts.name` and no `scripts.id` names a script to create: `bunny scripts deploy --force` creates it with a pull zone (`scripts.type`: `standalone` by default, or `middleware`), writes `"id"` into that `bunny.jsonc`, and deploys to it; without `--force` it stops with exit 1 and creates nothing. A deploy that created its script adds `Created` (`Id`, `Name`, `Type`, `Hostname`, `ConfigFile`) to `Id`, `File`, `Published` under `--output json`. `deploy --force` never prompts. Run it once and commit the file: every `deploy --force` without the id creates another script, so never put `--force` in CI. If stderr says a script "may have been created" (the API's answer was lost: no network, a 5xx, an answer that could not be read), do not run `deploy --force` again: the JSON document then holds only the failure, and a retry creates a second script and pull zone. Run `bunny scripts list`, and if a new script of that name is there, write its id as `scripts.id` first.

Under `--output json` every key of a command's document is PascalCase. An error keeps the CLI's lower-case keys: `{ "error", "hint", "status", "field", "validationErrors" }` (all but the first only when they apply).

When the script is chosen via the interactive prompt, these commands (`show`, `stats`, `env`, `deployments`) offer to link the directory to it. Pass `--link` to link without the prompt, or `--no-link` to skip it.

## Typical workflows

```bash
# New project from scratch: scaffold, create remote script, deploy
bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy
cd my-script
bunny scripts deploy dist/index.js

# Existing project: create the remote script, then deploy
bunny scripts create            # links .bunny/script.json + creates a pull zone
bunny scripts deploy dist/index.js

# Existing remote script: link the directory first
bunny scripts link
bunny scripts deploy dist/index.js
```

---

## `bunny scripts init` — Scaffold a project from a template

```bash
bunny scripts init                                                                       # interactive wizard
bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy
bunny scripts init --name my-script --type standalone --template Empty --github-actions --deploy
bunny scripts init --repo owner/my-template                                              # custom template (shorthand)
bunny scripts init --template-repo https://github.com/owner/my-template                  # custom template (full URL)
```

| Flag                        | Description                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `--name`                    | Project directory name                                                               |
| `--type`                    | Script type: `standalone` or `middleware`                                            |
| `--template`                | Template name                                                                        |
| `--template-repo`, `--repo` | Git repository URL or GitHub `owner/repo` shorthand to use as template               |
| `--github-actions`          | Keep the template's GitHub Actions workflow (use `--no-github-actions` to remove it) |
| `--deploy`                  | Create script on bunny.net after scaffolding                                         |
| `--skip-git`                | Skip git initialization                                                              |
| `--skip-install`            | Skip dependency installation                                                         |
| `--install`                 | Install dependencies without asking (runs the template's install scripts)            |

- `--repo`/`--template-repo` without `--type` defaults to `standalone`.
- `init --output json` asks nothing: pass `--name`, and `--type` unless `--template-repo` is given. It prints `Directory`, `Type` (`standalone` or `middleware`), `Template` (`Custom` for a repository), `GithubActions`, `DependenciesInstalled`, and `Script` (`Id`, `Name`, `Hostname`) only when `--deploy` created one. Progress lines go to stderr.
- A custom repository's dependencies are installed only with `--install` (or a yes at the terminal): without it, a scripted run skips the install and reports `DependenciesInstalled: false`. A catalogue template is installed without asking when `--name` is given; the wizard asks. `--no-install` is `--skip-install`; `--install --skip-install` is refused.
- `init --deploy` never fails on the creation: the project is made, a warning says why, and the exit code is 0. `Script` is absent from the document when no script was created; it is present when the script was created and only linking the project to it failed, and the warning then gives the `bunny scripts link --id <id>` to run. `DependenciesInstalled: false` does not mean that no code of the template ran. If the warning says the script "may exist", check `bunny scripts list` before creating one.
- With `--github-actions`, git is initialized automatically and the `SCRIPT_ID` to add as a GitHub repo secret is printed after script creation.
- The interactive wizard offers an optional custom domain after creating the script (same DNS + HTTPS flow as `domains add`). If the domain is in one of the account's Bunny DNS zones, it offers — after confirmation — to add or repoint the DNS record, then issues SSL straight away since DNS is already live on bunny's resolvers. A domain delegated to bunny's nameservers with no zone in the account gets an offer to create the zone first.

---

## `bunny scripts create` — Create a remote Edge Script

Creates the script on bunny.net without scaffolding a project. Use when a local project already exists and needs a remote script before `deploy`.

```bash
bunny scripts create                                  # current directory name + link
bunny scripts create my-script --type middleware
bunny scripts create my-script --no-pull-zone --no-link
bunny scripts create my-script --domain shop.example.com
```

| Flag               | Description                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `--type`           | Script type: `standalone` or `middleware` (defaults to manifest, prompts if interactive) |
| `--pull-zone`      | Create a linked pull zone (default: true). Use `--no-pull-zone` to skip.                 |
| `--pull-zone-name` | Name for the linked pull zone                                                            |
| `--link`           | Link this directory to the new script (default: true). Use `--no-link` to skip.          |
| `--domain`         | Add a custom domain to the new script's pull zone (prompted when interactive)            |

`create --output json` asks nothing and prints `Id`, `Name`, `Type` (`standalone` or `middleware`), `Hostname`, `Linked`, `CustomDomain`. It needs a type: `--type`, or the one `bunny scripts init` wrote to `.bunny/script.json`; with neither it fails before creating anything. With `--domain` the domain is added and nothing more; if that fails the document gains `CustomDomainError` and the exit code is 1, and the script exists: do not create it again. An error saying the script "may exist" means the API's answer could not be read: check `bunny scripts list` before retrying, since a second `create` may make a second script of the same name.

---

## `bunny scripts deploy` — Upload and publish code

```bash
bunny scripts deploy dist/index.js                    # deploy and publish
bunny scripts deploy dist/index.js --skip-publish     # upload without publishing
bunny scripts deploy dist/index.js 12345              # target a specific script
```

| Flag             | Description                                                                |
| ---------------- | -------------------------------------------------------------------------- |
| `--skip-publish` | Upload code without publishing                                             |
| `--force`, `-f`  | Create the script `bunny.jsonc` names, with a pull zone, when it has no id |

After publishing, the live URL and any custom domains are printed. The last deployment always wins, whether triggered by GitHub Actions or a manual CLI deploy.

---

## `bunny scripts link` — Link the current directory

Writes `.bunny/script.json` so subsequent commands resolve the script without an ID.

```bash
bunny scripts link                                    # interactive selection
bunny scripts link --id <script-id>                   # non-interactive
```

Under `--output json` nothing is asked: pass `--id`.

---

## `bunny scripts list` / `show`

```bash
bunny scripts list                                    # all scripts (alias: ls)
bunny scripts list --output json
bunny scripts show <script-id>                        # details incl. hostnames + SSL status
bunny scripts show                                    # linked script
```

`--output json` prints documents the CLI defines: PascalCase keys, UTC instants, `null` for a missing value. `list` is an array sorted by name; each script has `Id`, `Name`, `Type` (`standalone`, `middleware`), `LastModified`, `DefaultHostname`, `SystemHostname`, `CurrentReleaseId`, `PullZones` (`Id`, `Name`, `Hostname`), `Integration`, `MonthlyRequests`, `MonthlyCpuTimeMs`, `MonthlyCost`. `show` adds `Variables` (`Id`, `Name`, `DefaultValue`, `Required`) and `Hostnames` (`Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType`, `CertificateKeyType`). `show` can also print `Type: "dns"`. The deployment key is not printed. If the hostnames of a linked pull zone cannot be read, `show` still succeeds: it prints a warning on stderr in every format and lists the hostnames it could read.

---

## `bunny scripts stats` — Usage statistics

Request, CPU, and cost totals plus a per-bucket requests-served bar chart (text mode). Defaults to the last 30 days. With no ID and no link, prompts to pick a script and offers to link the directory; in `--output json` mode it errors instead.

```bash
bunny scripts stats
bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
bunny scripts stats 12345 --hourly
bunny scripts stats 12345 --output json
bunny scripts stats --no-link                         # interactive pick without the link prompt
```

| Flag       | Description                                                                        |
| ---------- | ---------------------------------------------------------------------------------- |
| `--from`   | Start: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to 30 days ago         |
| `--to`     | End: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to today                 |
| `--hourly` | Group statistics by hour instead of by day                                         |
| `--link`   | After an interactive pick, link the directory (use `--no-link` to skip the prompt) |

Dates are UTC: `2026-05-01` is midnight UTC, `2026-05-01T10:00` is UTC unless it carries a zone (`Z`, `+02:00`). Other forms (`2026/05/01`, `May 1 2026`) are refused before any request.

`--output json` prints `From`, `To` (the instants asked for, or `null`), `Hourly`, `TotalRequests`, `TotalCpuTimeMs`, `AverageCpuTimeMs`, `TotalMonthlyCost` and `Buckets` (`Time`, `Requests`, `AverageCpuTimeMs`, `TotalCpuTimeMs`; `null` where the API reported nothing for that step).

---

## `bunny scripts delete` — Delete a script

Requires double confirmation (or `--force`). Under `--output json`, or with no terminal, `--force` is required.

```bash
bunny scripts delete <script-id>
bunny scripts delete                                  # linked script
bunny scripts delete <script-id> --force
```

---

## Deployments

### `bunny scripts deployments list`

```bash
bunny scripts deployments list                        # linked script (alias: ls)
bunny scripts deployments list <script-id>
bunny scripts deployments list --limit 10            # at most ten, newest first
bunny scripts deployments list --output json
```

Without `--limit` it shows what the API returns in one request. With it, it shows at most that many, newest first; a bare or repeated `--limit` is an error. `--output json` prints an array, newest first: `Id`, `Uuid`, `Status` (`live`, `archived`), `Author`, `AuthorEmail`, `Note`, `CommitSha`, `ReleasedAt`, `PublishedAt` (`null` when never published). The release's code is not printed.

### `bunny scripts deployments publish` — Roll back to a past release

Re-publishes an earlier release by its release ID (from `deployments list`) without touching the current code. Confirms unless `--force`; under `--output json`, or with no terminal, `--force` is required.

```bash
bunny scripts deployments publish <release-id>
bunny scripts deployments publish <release-id> <script-id>
bunny scripts deployments publish <release-id> --force
```

| Flag      | Description                                                 |
| --------- | ----------------------------------------------------------- |
| `--force` | Skip the confirmation prompt                                |
| `--link`  | After an interactive pick, link the directory to the script |

---

## Environment variables

All `env` subcommands default to the linked script. `env list` and `env pull` take a trailing `[id]`; `env set` and `env remove` use `--id <script-id>` (their positionals are the variable name and value). All accept `--link` (see the resolution note above).

### `bunny scripts env list`

```bash
bunny scripts env list                                # alias: ls
bunny scripts env list --output json
```

### `bunny scripts env set`

Variable names are uppercased. Runs interactively when arguments are omitted. Under `--output json` nothing is asked: pass the name and the value. A value given on the command line is a plain variable unless `--secret` is passed.

```bash
bunny scripts env set MY_VAR value
bunny scripts env set API_KEY secret-value --secret   # encrypted secret
```

### `bunny scripts env remove`

Interactive picker when no name is given; confirms unless `--force`. Under `--output json` pass the name and `--force`; with nothing to remove it prints `{ "Removed": false }`.

```bash
bunny scripts env remove MY_VAR
bunny scripts env rm MY_VAR -f
```

### `bunny scripts env pull`

Pull environment variables to `.bunny/.env` (secrets are not included). Under `--output json` they are printed and no file is written.

```bash
bunny scripts env pull
bunny scripts env pull --force                        # overwrite existing .env without prompting
```

---

## Custom domains

A script's domains live on its linked pull zone — these commands operate on that pull zone. Pass a trailing `[id]` (or `--id`) to target a non-linked script, and `--pull-zone <id>` when a script has multiple linked zones. (`bunny scripts hostnames` is a hidden alias.)

### `bunny scripts domains add`

SSL is **not** requested by default — a free certificate can only be issued once DNS points at bunny.net, so the command prints the `CNAME` record to create. Interactively it offers to wait for DNS propagation (up to 10 minutes) and issues the certificate automatically.

```bash
bunny scripts domains add shop.example.com            # print CNAME, optionally wait
bunny scripts domains add shop.example.com --wait     # wait for DNS, then enable HTTPS — no prompts
bunny scripts domains add shop.example.com --ssl      # request SSL now (DNS must already point at bunny.net)
bunny scripts domains add shop.example.com --ssl --no-force-ssl
bunny scripts domains add shop.example.com 12345      # non-linked script
```

| Flag             | Description                                                             |
| ---------------- | ----------------------------------------------------------------------- |
| `--ssl`          | Issue a free SSL certificate now and force HTTPS (requires DNS pointed) |
| `--wait`         | Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL   |
| `--no-force-ssl` | When issuing SSL, keep serving HTTP instead of redirecting to HTTPS     |
| `--pull-zone`    | Pull zone ID (required if the script has multiple linked zones)         |

`domains add --output json` asks nothing and prints `Hostname`, `PullZoneId`, `CnameTarget`, `Ssl`, `ForceSSL`, `SslError`. Exit code 1 with that document printed means the domain was added and a certificate asked for with `--ssl` or `--wait` was not issued; `SslError` says why. Any other failure prints an error document (`error`) instead, and the domain may not have been added. `--wait` gives up after 10 minutes, and at once on a failure waiting cannot fix (a rejected API key, a hostname no longer on the pull zone).

### `bunny scripts domains ssl`

Request a free SSL certificate after DNS points at bunny.net. HTTP redirects to HTTPS by default.

```bash
bunny scripts domains ssl shop.example.com
bunny scripts domains ssl shop.example.com --no-force-ssl
```

### `bunny scripts domains list` / `remove`

```bash
bunny scripts domains list                            # domains with SSL + Force SSL status (alias: ls)
bunny scripts domains remove shop.example.com         # system hostnames cannot be removed
bunny scripts domains remove shop.example.com --force
```

`domains list --output json` is an array of hostnames with the keys `show` uses for them: `Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType`, `CertificateKeyType`. `domains remove --output json` asks nothing, so it needs `--force`.

---

## `bunny scripts docs`

Open the Edge Scripts documentation in your browser. No login is needed. With `--output json` the browser is opened all the same, and the document is `{ "Url": "https://bunny.net/docs/scripting" }`.

```bash
bunny scripts docs
```

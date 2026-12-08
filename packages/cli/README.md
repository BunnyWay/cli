# @bunny.net/cli

Command-line interface for [bunny.net](https://bunny.net) — manage databases, static sites, apps (Magic Containers), Edge Scripts, and more from your terminal.

## Installation

```bash
# Shell installer (downloads prebuilt binary)
curl -fsSL https://cli.bunny.net/install.sh | sh

# Or via npm
npm install -g @bunny.net/cli
```

## Quick Start

```bash
# Authenticate with your bunny.net account
bunny login

# Or set up a profile with an API key directly
bunny config init --api-key bny_xxxxxxxxxxxx

# List your databases
bunny db list

# Create a new database
bunny db create
```

## Commands

### `bunny login`

Authenticate with bunny.net via the browser.

```bash
# Browser-based login
bunny login

# Login to a specific profile
bunny login --profile staging

# Overwrite existing profile without prompting
bunny login --force

# Skip the browser entirely (remote machines, containers, CI)
bunny login --api-key "$BUNNYNET_API_KEY"
```

#### Remote and headless machines

The browser flow needs a browser you can actually see, which rules out SSH sessions, CI jobs, containers, and Unix hosts with no display server. `bunny login` checks for those before it opens anything.

With a terminal, it warns which case it hit, then offers to take an API key at a masked prompt (create one in the dashboard under Account Settings > API) or to print the login URL together with the `ssh -L` forward that makes the callback reachable. Without one, as with an agent or a CI job, it exits with a hint instead of waiting on a callback nothing can answer.

So for unattended runs, pass the key:

```bash
bunny login --api-key "$BUNNYNET_API_KEY"
```

Add `--output json` to get `{ "authenticated": true, "profile": "...", "name": "..." }` on stdout instead of the greeting.

The CLI checks the key against the API before writing the profile, so a bad one fails here rather than on the next command. You can also skip `bunny login` entirely and export `BUNNYNET_API_KEY`; it takes priority over any stored profile.

### `bunny logout`

Remove a stored authentication profile.

```bash
bunny logout
bunny logout --force
```

### `bunny whoami`

Show the currently authenticated account, including your name, email, and account ID.

```bash
bunny whoami
# Logged in as Jamie Barton (jamie@bunny.net) 🐇
# Account ID: 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d
# Profile: default

bunny whoami --output json
bunny whoami --profile staging
```

### `bunny open`

Open the bunny.net dashboard in your default browser. Uses `BUNNYNET_DASHBOARD_URL` if set, otherwise `https://dash.bunny.net`.

```bash
bunny open

# Print the URL instead of opening it
bunny open --print

# Print as JSON
bunny open --print --output json
```

### `bunny docs`

Open the bunny.net documentation in your default browser.

```bash
bunny docs
```

### `bunny config`

Manage CLI configuration and profiles.

```bash
# First-time setup
bunny config init
bunny config init --api-key bny_xxxxxxxxxxxx

# View resolved configuration
bunny config show
bunny config show --output json

# Manage named profiles
bunny config profile create staging
bunny config profile create staging --api-key bny_xxxxxxxxxxxx
bunny config profile delete staging
bunny config profile delete staging --force
```

Deleting a profile removes its stored API key and asks for confirmation first. `delete` is also available as `rm`, as it is on `bunny db delete` and `bunny scripts delete`. Pass `--force` in scripts or with `--output json`. A missing profile is an error.

### `bunny db`

Manage databases.

Most `db` commands accept an optional `<database-id>` positional argument. When omitted, the CLI resolves the target in this order:

1. Explicit `<database-id>` argument
2. `.bunny/database.json` manifest written by `bunny db link`
3. `BUNNY_DATABASE_URL` in a `.env` file (walked up from the current directory) matched against your database list
4. Interactive selection prompt

For `db shell`, the CLI also reads `BUNNY_DATABASE_AUTH_TOKEN` from `.env` to skip token generation. `db quickstart` prints both variables ready to paste; `db create --token --save-env` writes them for you.

#### `bunny db create`

Create a new database. Interactively prompts for name and region selection (automatic, single region, or manual) when flags are omitted. `--mode` answers that prompt from the command line: `auto` lets bunny pick, `single` takes the closest region, and `manual` needs a terminal to pick in. It pairs with the prompt, not with `--primary`: naming the regions yourself leaves `--mode` nothing to choose, so passing both is an error, and `--replicas` only means something next to `--primary`. After creation, prompts to link the directory, generate an auth token, and save credentials to `.env`.

It also offers a schema to start from. Picking a template writes its SQL to `migrations/0001_<template>.sql` and applies it to the new database as its first migration, so the schema is versioned in your project and recorded in the migration history from the start. `--template` answers that prompt: pass a template name, or `none` for an empty database. A project that already has migrations refuses a template, because the new file would be applied out of order.

Available templates: `blog`, `booking`, `course-platform`, `crm`, `ecommerce`, `feature-flags`, `forms`, `helpdesk`, `invoicing`, `saas-starter`, `video-platform`.

```bash
# Interactive — prompts for name and region mode
bunny db create

# Let bunny pick the regions instead of asking
bunny db create --name mydb --mode auto

# Single region
bunny db create --name mydb --primary FR

# Multi-region with replicas
bunny db create --name mydb --primary FR,DE --replicas UK,NY

# Start from a schema template, applied as the first migration
bunny db create --name mydb --template blog

# Skip the schema prompt and start empty
bunny db create --name mydb --template none

# Fully non-interactive (CI / scripts)
bunny db create --name mydb --primary FR --link --token --save-env --output json
```

| Flag               | Description                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `--name`           | Database name                                                                            |
| `--mode`           | Region selection mode, skipping the prompt: `auto`, `single`, or `manual`                |
| `--primary`        | Comma-separated primary region IDs (e.g. `FR` or `FR,DE`)                                |
| `--replicas`       | Comma-separated replica region IDs (e.g. `UK,NY`)                                        |
| `--storage-region` | Override auto-detected storage region                                                    |
| `--link`           | Link the current directory to the new database (skips prompt). Use `--no-link` to skip.  |
| `--token`          | Generate a full-access auth token (skips prompt). Use `--no-token` to skip.              |
| `--save-env`       | Save `BUNNY_DATABASE_URL` and `BUNNY_DATABASE_AUTH_TOKEN` to `.env`. Requires `--token`. |
| `--template`       | Schema template to start from (skips prompt). `none` creates an empty database.          |
| `--dir`            | Directory the template's migration is written to (default: `migrations`)                 |

In `--output json` mode, prompts are suppressed entirely: flags are the only way to opt in to linking, token creation, and `.env` writes. The JSON output gains `linked`, `token`, `saved_to_env`, `template`, and `migration` fields reflecting what happened.

#### `bunny db list`

List all databases. Shows ID, name, status, primary region, and size.

```bash
bunny db list
bunny db list --output json
```

#### `bunny db show`

Show details for a single database.

```bash
bunny db show <database-id>
bunny db show
bunny db show --output json
```

#### `bunny db link`

Link the current directory to a database. Saves `{ id, name }` to `.bunny/database.json` so subsequent `db` commands resolve the target without `BUNNY_DATABASE_URL` in `.env`. With no argument, lists all databases for interactive selection.

```bash
# Interactive selection
bunny db link

# Direct link by ID
bunny db link <database-id>
```

`bunny db create` offers to link the new database, and `bunny db delete` removes a stale link automatically when it points at the deleted database.

#### `bunny db delete`

Permanently delete a database. Requires double confirmation (or `--force` to skip).

```bash
bunny db delete <database-id>
bunny db delete --force
```

| Flag      | Description               |
| --------- | ------------------------- |
| `--force` | Skip confirmation prompts |

#### `bunny db regions list`

List configured primary and replica regions for a database.

```bash
bunny db regions list
bunny db regions list <database-id>
```

#### `bunny db regions add`

Add primary or replica regions to a database.

```bash
bunny db regions add --primary FR,DE
bunny db regions add --replicas UK,NY
bunny db regions add --primary FR --replicas UK
```

| Flag         | Description                               |
| ------------ | ----------------------------------------- |
| `--primary`  | Comma-separated primary region IDs to add |
| `--replicas` | Comma-separated replica region IDs to add |

#### `bunny db regions remove`

Remove primary or replica regions from a database.

```bash
bunny db regions remove --primary FR
bunny db regions remove --replicas UK,NY
```

| Flag         | Description                                  |
| ------------ | -------------------------------------------- |
| `--primary`  | Comma-separated primary region IDs to remove |
| `--replicas` | Comma-separated replica region IDs to remove |

#### `bunny db regions update`

Interactively update region configuration. Shows all available regions with current ones pre-selected — toggle on/off and confirm.

```bash
bunny db regions update
bunny db regions update <database-id>
```

#### `bunny db usage`

Show usage statistics for a database.

```bash
bunny db usage <database-id>
bunny db usage --period 7d
bunny db usage --output json
```

#### `bunny db quickstart`

Generate a quickstart guide for connecting to a database.

```bash
bunny db quickstart
bunny db quickstart <database-id> --lang typescript
```

Languages: `typescript`, `go`, `rust`, `dotnet`. Prints the `.env` values, the install command, and a ready-to-use snippet; the TypeScript one uses [`@bunny.net/database-client`](../database-client).

#### `bunny db shell`

Open an interactive SQL shell for a database. Supports multiple output modes, sensitive column masking, persistent history, and a set of dot-commands for quick introspection.

When no `--token` is supplied and `BUNNY_DATABASE_AUTH_TOKEN` is not set, the shell session is active for 30 minutes. Re-run the command to reconnect, or pass `--token` / set `BUNNY_DATABASE_AUTH_TOKEN` to use your own credentials.

```bash
# Interactive shell (auto-detects database from .env)
bunny db shell

# Specify a database ID
bunny db shell <database-id>

# Execute a query and exit
bunny db shell "SELECT * FROM users"
bunny db shell <database-id> "SELECT * FROM users"
bunny db shell --execute "SELECT COUNT(*) FROM posts"

# Output modes
bunny db shell -m json -e "SELECT * FROM users"
bunny db shell -m csv -e "SELECT * FROM users"
bunny db shell -m markdown -e "SELECT * FROM users"

# Execute a SQL file
bunny db shell -e seed.sql
bunny db shell seed.sql

# Show sensitive columns unmasked
bunny db shell --unmask

# Direct connection (skip API lookup)
bunny db shell --url libsql://01KCHBG8C5KSFGG0VRNFQ7EK7X-my-app.lite.bunnydb.net --token ey...
```

| Flag        | Alias | Description                                                |
| ----------- | ----- | ---------------------------------------------------------- |
| `--execute` | `-e`  | Execute a SQL statement and exit                           |
| `--mode`    | `-m`  | Output mode: `default`, `table`, `json`, `csv`, `markdown` |
| `--unmask`  |       | Show sensitive column values unmasked                      |
| `--url`     |       | Database URL (skips API lookup)                            |
| `--token`   |       | Auth token (skips token generation)                        |

**Dot-commands** (available in interactive mode):

| Command            | Description                               |
| ------------------ | ----------------------------------------- |
| `.tables`          | List all tables                           |
| `.describe TABLE`  | Show column details for a table           |
| `.schema [TABLE]`  | Show CREATE statements                    |
| `.indexes [TABLE]` | List indexes                              |
| `.fk TABLE`        | Show foreign keys for a table             |
| `.er`              | Show entity-relationship overview         |
| `.count TABLE`     | Count rows in a table                     |
| `.size TABLE`      | Show table stats (rows, columns, indexes) |
| `.truncate TABLE`  | Delete all rows from a table              |
| `.dump [TABLE]`    | Dump schema and data as SQL               |
| `.read FILE`       | Execute SQL statements from a file        |
| `.mode [MODE]`     | Set output mode                           |
| `.timing`          | Toggle query execution timing             |
| `.mask`            | Enable sensitive column masking           |
| `.unmask`          | Disable sensitive column masking          |
| `.clear-history`   | Clear command history                     |
| `.help`            | Show available commands                   |
| `.quit` / `.exit`  | Exit the shell                            |

**Sensitive column masking**: Columns matching patterns like `password`, `secret`, `api_key`, `auth_token`, `ssn`, etc. are masked by default (`********`). Email columns are partially masked (`a••••e@example.com`). Use `.unmask` or `--unmask` to reveal values.

#### `bunny db studio`

Open a read-only table viewer in your browser. Spins up a local server, generates a short-lived auth token if needed, and opens the studio UI.

```bash
# Auto-detect database (link, .env, or interactive)
bunny db studio

# Specific database
bunny db studio <database-id>

# Custom port
bunny db studio --port 3000

# Don't auto-open the browser
bunny db studio --no-open

# Use explicit credentials (skips API lookup)
bunny db studio --url libsql://01KCHBG8C5KSFGG0VRNFQ7EK7X-my-app.lite.bunnydb.net --token ey...
```

| Flag        | Description                                     |
| ----------- | ----------------------------------------------- |
| `--port`    | Port for the local studio server (default 4488) |
| `--url`     | Database URL (skips API lookup)                 |
| `--token`   | Auth token (skips token generation)             |
| `--no-open` | Don't automatically open the browser            |

#### `bunny db migrations create`

Create an empty, numbered migration file. The filename is the migration's identity, so the numeric prefix decides the order `apply` runs them in.

```bash
# Creates migrations/0001_add_users_table.sql
bunny db migrations create add_users_table

# Names are slugified, so quoting works
bunny db migrations create "add users table"

# Custom directory
bunny db migrations create add_index --dir db/migrations
```

| Flag    | Description                                  |
| ------- | -------------------------------------------- |
| `--dir` | Migrations directory (default: `migrations`) |

Aliased as `bunny db migrations new`. Creation never auto-detects an ORM output directory: writing a hand-authored file there would bypass the ORM's own journal.

The new file holds only a comment, so add SQL before applying it; `apply` rejects a migration with no statements.

#### `bunny db migrations list`

Show which migrations have been applied. Read-only: it never creates the tracking table.

```bash
bunny db migrations list
bunny db migrations list <database-id>
bunny db migrations list --output json
```

| Flag        | Description                                          |
| ----------- | ---------------------------------------------------- |
| `--dir`     | Migrations directory (default: `migrations`)         |
| `--pattern` | Migration glob relative to `--dir` (default `*.sql`) |
| `--url`     | Database URL (skips API lookup)                      |
| `--token`   | Auth token (skips token generation)                  |

Aliased as `ls` and `status`. Each migration is reported in one of five states:

| State          | Meaning                                                |
| -------------- | ------------------------------------------------------ |
| `Applied`      | On disk and recorded, checksums match                  |
| `Pending`      | On disk, not yet applied                               |
| `Modified`     | Recorded, but the file changed since it was applied    |
| `Missing`      | Recorded, but the file is no longer on disk            |
| `Out of order` | Pending, but sorts before an already-applied migration |

#### `bunny db migrations apply`

Apply every pending migration, in filename order. Each file runs as one atomic batch together with its tracking row, so a migration either lands and is recorded or neither happens. Foreign keys are deferred for the batch, so table rebuilds work. The run stops at the first failure and leaves the remaining migrations pending.

```bash
# Apply all pending migrations
bunny db migrations apply

# Show what would run, without writing
bunny db migrations apply --dry-run

# Apply drizzle-kit output
bunny db migrations apply --dir drizzle

# Nested ORM layouts
bunny db migrations apply --dir drizzle --pattern "*/migration.sql"
```

| Flag            | Description                                               |
| --------------- | --------------------------------------------------------- |
| `--dir`         | Migrations directory (default: `migrations`)              |
| `--pattern`     | Migration glob relative to `--dir` (default `*.sql`)      |
| `--url`         | Database URL (skips API lookup)                           |
| `--token`       | Auth token (skips token generation)                       |
| `--dry-run`     | List the migrations that would run, without applying them |
| `-f, --force`   | Skip confirmation prompts                                 |
| `--allow-drift` | Apply despite modified, missing, or out-of-order history  |

`--dry-run` and a declined confirmation leave the database untouched, including the tracking table. When the history has drifted, `apply` refuses and applies nothing unless `--allow-drift` is passed. The confirmation prompt is skipped automatically when stdin is not an interactive terminal, so CI runs don't hang.

Applied migrations are recorded in a `__bunny_migrations` table. The `__` prefix keeps it out of studio and REST introspection.

When `migrations/` doesn't exist and no `--dir` is given, `drizzle/` is used if present, so `drizzle-kit generate` output works without configuration.

Every migration file is parsed before the first database write, so a malformed later file cannot leave a run half-complete.

#### `bunny db tokens create`

Generate an auth token for a database. The database ID can be provided as a positional argument or auto-detected from `BUNNY_DATABASE_URL` in a `.env` file.

```bash
# Provide database ID explicitly
bunny db tokens create <database-id>

# Auto-detect from .env BUNNY_DATABASE_URL
bunny db tokens create

# Read-only token
bunny db tokens create --read-only

# Token with expiry (duration shorthand or RFC 3339)
bunny db tokens create --expiry 30d
bunny db tokens create --expiry 2026-12-31T23:59:59Z
```

| Flag           | Description                                                               |
| -------------- | ------------------------------------------------------------------------- |
| `--read-only`  | Generate a read-only token (default: full access)                         |
| `-e, --expiry` | Token expiry — duration (`30d`, `12h`, `1w`, `1m`, `1y`) or RFC 3339 date |

#### `bunny db tokens invalidate`

Invalidate all auth tokens for a database. Prompts for confirmation unless `--force` is passed.

```bash
bunny db tokens invalidate <database-id>
bunny db tokens invalidate --force
```

### `bunny registry`

> **Experimental** internal use only

Push and inspect images on the bunny.net OCI registry, the platform's own registry available to every account. The endpoint defaults to `registry.bunny.net`; set the `BUNNYNET_REGISTRY_URL` environment variable to override it.

This is the registry you push _to_. Connecting a third-party registry that bunny.net should pull _from_ (GitHub, Docker Hub) is `bunny apps registries` instead, where this registry also appears as a `bunny.net` source.

```bash
bunny registry push myapp:latest                      # push, deriving repository/tag from the image
bunny registry push myapp:dev --repository myapp --tag v1
bunny registry list                                   # list repositories (alias: ls)
bunny registry tags myapp                             # list tags for a repository
```

`push` currently uses Docker to read the local image; `list` and `tags` talk to the registry directly. On the registry itself repositories are namespaced by your account id (`<account-id>/myapp`); the CLI adds and hides that prefix automatically, so you always work with the bare repository name.

### `bunny dns`

Manage DNS through two resource groups: **`bunny dns record`** (the entries within a zone) and **`bunny dns zone`** (the zone itself — settings, DNSSEC, logging, stats, nameservers). The `[domain]` argument accepts either the zone's domain name or its numeric zone ID, and is optional everywhere — omit it and you'll be prompted to pick a zone. `record update`/`record remove` likewise prompt you to pick a record when the ID is omitted. `record` aliases to `records`/`rec`; `zone` aliases to `zones` (and `domain`/`domains`).

```bash
# Records — list within a zone
bunny dns record list example.com
bunny dns rec ls example.com

# Add records (use '@' for the zone apex)
bunny dns record add example.com api A 198.51.100.1
bunny dns record add example.com '@' MX mail.example.com 10
bunny dns record add example.com '@' SRV 10 0 389 sip.example.com
bunny dns record add example.com '@' CAA '0 issue "letsencrypt.org"'

# Link a record to a pull zone or Edge Script
bunny dns record add example.com cdn PullZone --pull-zone 12345
bunny dns record add example.com fn Script --script 67890

# Interactive wizard — omit the record type (or all args) to be prompted
bunny dns record add
bunny dns record add example.com

# Update / remove a record by its ID
bunny dns record update example.com 123 --value 198.51.100.2 --ttl 3600
bunny dns record remove example.com 123

# Import / export a BIND zone file
bunny dns record import example.com ./zonefile.txt
bunny dns record export example.com                  # print to stdout
bunny dns record export example.com --file ./my.zone # write to a path
bunny dns record export example.com --save           # write to ./example.com.zone

# Zones — lifecycle
bunny dns zone list
bunny dns zone create example.com
bunny dns zone create             # prompts for the domain (alias: add)
bunny dns zone show example.com
bunny dns zone delete example.com

# Query statistics (defaults to the last 30 days; text mode draws a bar chart)
bunny dns zone stats example.com
bunny dns zone stats example.com --from 2026-05-01 --to 2026-05-31

# Nameservers to set at your registrar (custom if enabled, else bunny.net defaults)
bunny dns zone nameservers example.com
bunny dns zone ns example.com

# DNSSEC — enable prints the DS record to register at your domain registrar
bunny dns zone dnssec enable example.com
bunny dns zone dnssec disable example.com

# DNS query logging — enable to start collecting logs (optionally anonymize IPs)
bunny dns zone logging enable example.com
bunny dns zone logging enable example.com --anonymize-ip --anonymization drop
bunny dns zone logging disable example.com
```

Positional value ordering for `record add` follows the record type: `A`/`AAAA`/`CNAME`/`TXT`/`NS` take a single value, `MX` takes `<value> <priority>`, `SRV` takes `<priority> <weight> <port> <target>`, and `CAA` takes a single quoted `'<flags> <tag> "<value>"'` string. `PullZone` and `Script` records take no positional value — pass `--pull-zone <id>` or `--script <id>` instead. Omit the record type (or all arguments) to run an interactive wizard that prompts for the zone, type, and per-type values.

| Flag                                                                                                | Commands                                                                      | Description                                                          |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `--ttl`                                                                                             | `record add`, `record update`                                                 | Time to live in seconds                                              |
| `--comment`                                                                                         | `record add`, `record update`                                                 | Optional comment for the record                                      |
| `--pull-zone`, `--script`                                                                           | `record add`, `record update`                                                 | Link a `PullZone` / `Script` record by ID                            |
| `--name`, `--value`, `--type`, `--priority`, `--weight`, `--port`, `--flags`, `--tag`, `--disabled` | `record update`                                                               | Edit individual record fields (see `bunny dns record update --help`) |
| `--file`, `--save`                                                                                  | `record export`                                                               | Write to a path, or to `<domain>.zone` in the current directory      |
| `--from`, `--to`                                                                                    | `zone stats`                                                                  | Date range (defaults to the last 30 days)                            |
| `--anonymize-ip`, `--anonymization`                                                                 | `zone logging enable`                                                         | Anonymize client IPs in logs (`onedigit` \| `drop`)                  |
| `--force`                                                                                           | `record remove`, `zone delete`, `zone dnssec disable`, `zone logging disable` | Skip the confirmation prompt                                         |

### `bunny storage`

Manage Edge Storage through two resource groups: **`bunny storage zones`** (the zone itself: create, list, inspect, update, delete; alias `zone`, plus hidden `bucket`/`buckets`) and **`bunny storage files`** (the files within a zone; alias `file`). Zone management uses the account API key; file operations use the zone's own password and a region-specific host, both resolved automatically from the zone. `zones` commands take the zone as an optional `[zone]` positional; `files` commands take it as the `--zone`/`-z` flag (their positional is the file path). Either accepts the zone name or its numeric ID. When the zone is omitted it resolves from the directory's linked zone (`bunny storage link`, stored in `.bunny/storage.json`), then an interactive picker, which offers to link the directory to the picked zone (except on destructive commands). Non-interactive runs (`--output json`, no TTY, or `--force`) error instead of prompting; pass a zone or link the directory.

A storage zone only holds files; a **pull zone** is what serves them on the web. `zones create` offers to create one (origin set to the new storage zone) and then to add a custom domain, or pass `--pull-zone`/`--domain` to do it non-interactively. Custom domains live on the pull zone and are managed with `bunny storage zones domains`.

The tier (`--tier hdd|ssd`, Standard or Edge), the main region, and S3 compatibility (`--s3`) are all fixed at creation, so `zones create` prompts for each of them when the flag is omitted. Edge (SSD) zones are always primaried in `DE`, so `--tier ssd` rejects any other `--region` rather than letting the API rewrite it silently; replication regions are unaffected. `zones list` reports the tier and S3 support per zone, and `zones show` reports both plus the S3 endpoint when it's enabled.

After creating a zone, `create` offers to link the directory to it (`--link`/`--no-link`), to print connection details (`--connection http|ftp|s3`, optionally as a client config with `--format`), and to save those details to `.env` (`--save-env`). Credentials are shown in full there because they were explicitly asked for; `zones credentials` masks them by default.

Saving to `.env` writes `BUNNY_STORAGE_ZONE`, `BUNNY_STORAGE_PASSWORD`, and `BUNNY_STORAGE_REGION` (lowercased, so it matches the S3 endpoint and the SDK region), plus `BUNNY_STORAGE_CDN_URL` when exactly one pull zone fronts the zone (several pull zones can share a storage origin, and picking one arbitrarily would put the wrong host in `.env`). An S3 connection writes the `AWS_*` equivalents instead. `zones show` reports the same CDN URL alongside the storage hostname, listing every one when a zone has more than one.

```bash
# Zones (lifecycle)
bunny storage zones list
bunny storage zones create                             # interactive: prompts for name and region (alias: add)
bunny storage zones create my-zone --region DE
bunny storage zones create my-zone --region NY --replication LA
bunny storage zones create my-zone --region DE --pull-zone   # also create a pull zone to serve it on the web
bunny storage zones create my-zone --region DE --domain cdn.example.com   # pull zone + custom domain
bunny storage zones create my-zone --tier ssd --s3        # Edge (SSD) tier (always DE) with S3-compatible access
bunny storage zones create my-zone --region DE --s3 --connection s3 --save-env   # print S3 credentials and write them to .env
bunny storage zones show my-zone
bunny storage zones update my-zone                     # interactive: edit settings, pre-filled with current values
bunny storage zones update my-zone --custom-404-path /404.html
bunny storage zones delete my-zone                     # confirms twice (yes/no, then type the zone name)

# Link the working directory to a zone so commands can omit it
bunny storage link my-zone
bunny storage unlink

# List the available storage regions
bunny storage regions

# Connection credentials: HTTP API, FTP, or S3 (one zone password, shaped per protocol)
bunny storage zones credentials my-zone                # pick a connection type, secret masked
bunny storage zones credentials my-zone --connection ftp --show-secret   # FTP host, username, password
bunny storage zones credentials my-zone --connection s3 --read-only      # use the read-only password as the secret
bunny storage zones credentials my-zone --format sdk   # @bunny.net/storage-sdk snippet (HTTP API)
bunny storage zones credentials my-zone --format rclone >> ~/.config/rclone/rclone.conf
set -a; eval "$(bunny storage zones credentials my-zone --format env)"; set +a   # AWS-compatible env vars, exported
bunny storage zones credentials my-zone --connection http --save-env     # write the variables to .env

# Files: list, upload, download, delete (paths are relative to the zone root)
bunny storage files list --zone my-zone
bunny storage files list images/                       # linked zone
bunny storage files upload ./photo.png --to images/
bunny storage files upload ./photo.png --checksum --content-type image/png
bunny storage files download images/photo.png --out ./local.png
bunny storage files remove images/photo.png
bunny storage files remove images/ --force             # trailing slash removes a directory

# Custom domains on the zone's pull zone
bunny storage zones domains list my-zone
bunny storage zones domains add cdn.example.com my-zone
bunny storage zones domains ssl cdn.example.com my-zone
bunny storage zones domains remove cdn.example.com my-zone

# Open the storage documentation
bunny storage docs
```

A trailing slash on a `files` path denotes a directory: `files list images/` lists that directory, and `files remove images/` deletes it and its contents recursively. Edge Storage file operations are powered by the [`@bunny.net/storage-sdk`](https://github.com/BunnyWay/edge-script-sdk/tree/main/libs/bunny-storage).

bunny.net's S3-compatible API is in preview and is opt-in per zone at creation (`zones create --s3`); it cannot be enabled on an existing zone. When a zone has it, `bunny storage zones show` surfaces its S3 endpoint, and `bunny storage zones credentials --connection s3` emits the endpoint, region, access key (the zone name), and secret (the zone password) as a table, as JSON (`--output json`), or as ready-to-use config for `rclone`, the AWS CLI, `s3cmd`, or your shell (`--format`). The table and JSON output mask the secret by default; pass `--show-secret` to reveal it (the S3 tool formats always emit it in full, since they're meant to be consumed by tools, and under `--output json` the config rides along in a `config` field). The access key and secret are the zone's existing name and password, so there's nothing new to rotate beyond the zone's own credentials.

The same command also serves the two protocols every zone has: `--connection http` (the base URL and `AccessKey` header, plus a `--format sdk` snippet for [`@bunny.net/storage-sdk`](https://github.com/BunnyWay/edge-script-sdk/tree/main/libs/bunny-storage)) and `--connection ftp` (host, username, password). `--format` implies its protocol, so a conflicting `--connection` is an error. `--save-env` writes the protocol's variables (`BUNNY_STORAGE_ZONE`, `BUNNY_STORAGE_PASSWORD`, `BUNNY_STORAGE_REGION`, or the `AWS_*` quad for S3) into whichever `.env` already holds one of them.

| Flag                                                                                        | Commands                                 | Description                                                                                                                           |
| ------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `--region`, `--replication`                                                                 | `zones create`                           | Primary region code, plus optional replication regions (any storage region except the primary; run `storage regions` to list them)    |
| `--tier` (`hdd` \| `ssd`), `--s3`                                                           | `zones create`                           | Storage tier and S3-compatible access; both are create-time only, and `--tier ssd` forces `DE` as the main region                     |
| `--link`, `--connection` (`http` \| `ftp` \| `s3`), `--format`, `--save-env`                | `zones create`                           | Post-create follow-ups: link the directory, print connection details (or a client config), and save them to `.env`                    |
| `--pull-zone`, `--pull-zone-name`, `--domain`                                               | `zones create`                           | Also create a pull zone (what serves the stored files on the web) and optionally a custom domain; interactively, `create` offers both |
| `--custom-404-path`, `--rewrite-404-to-200`, `--replication`                                | `zones update`                           | Edit zone settings; replication is additive since replicas can't be removed (see `bunny storage zones update --help`)                 |
| `--connection` (`http` \| `ftp` \| `s3`), `--save-env`                                      | `zones credentials`                      | Pick the protocol to print (prompts when omitted); save its variables to `.env`                                                       |
| `--format` (`sdk` \| `rclone` \| `aws` \| `s3cmd` \| `env`), `--read-only`, `--show-secret` | `zones credentials`                      | Emit a client config (`sdk` for the HTTP API, the rest for S3); use the read-only password; reveal the masked secret                  |
| `--zone`, `-z`                                                                              | all `files` commands                     | Storage zone name or ID (defaults to the linked zone)                                                                                 |
| `--to`                                                                                      | `files upload`                           | Remote path; a trailing slash uploads into that directory                                                                             |
| `--checksum`, `--content-type`                                                              | `files upload`                           | Send a SHA256 checksum for server-side verification; set the stored content type                                                      |
| `--out`                                                                                     | `files download`                         | Local destination path (defaults to the file name)                                                                                    |
| `--force`                                                                                   | `zones delete`, `files remove`, `unlink` | Skip the confirmation prompts                                                                                                         |

### `bunny scripts`

Manage Edge Scripts.

With `--output json`, every key of the document these commands print is PascalCase (`Id`, `Name`, `PullZones`). An error is printed as for every `bunny` command, with lower-case keys: `{ "error": …, "hint": …, "status": … }`.

The commands that need a script (`show`, `stats`, `delete`, `deploy`, `env`, `deployments`, `domains`) take the id you type, else `scripts.id` of the nearest `bunny.jsonc` when that file has a `scripts` section, else the linked script. The next entry has the rules. With `--config <path>` (`-c`) they read the file named instead.

#### The `scripts` section of `bunny.jsonc`

A project can say which script its commands act on, which file `deploy` uploads, which pull zones are the script's, and which directory of static files `deploy` serves beside it, in `bunny.jsonc`:

```jsonc
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "scripts": {
    "id": 12345,
    "main": "dist/index.js",
    "engine": { "kind": "bunny-deno", "compatibilityDate": "2026-12-01" },
    "pullZones": [{ "id": 67890, "name": "my-script" }],
    "assets": { "directory": "./public", "binding": "my-script-assets" },
  },
}
```

| Key                                | Description                                                                                                                                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts.id`                       | The Edge Script the project's commands act on. `bunny scripts list` shows the ids                                                                                                                          |
| `scripts.name`                     | The name a script is created under when the section has no `id`: by `deploy --force`, and by `create` when no name is typed. `create`, `link` and the picker's offer write it into a section that has none |
| `scripts.type`                     | The kind of that script: `"standalone"` or `"middleware"`. Left out, `deploy --force` creates a standalone script, and `create` asks or needs `--type`                                                     |
| `scripts.main`                     | The built file `deploy` uploads, relative to `bunny.jsonc`, inside the project, with `/` between directories                                                                                               |
| `scripts.engine.kind`              | The runtime the script is written for: `"bunny-deno"`. Checked; nothing is sent yet                                                                                                                        |
| `scripts.engine.compatibilityDate` | The date whose runtime behaviour the script expects (`YYYY-MM-DD`). Checked; nothing is sent yet                                                                                                           |
| `scripts.pullZones`                | The script's pull zones, a list of `{ "id": …, "name": … }`. A deploy with `assets` sets up each of them; `deploy --force` and `create` write the zone linked to the script they made                      |
| `scripts.assets.directory`         | The directory whose files `deploy` uploads, relative to `bunny.jsonc`, inside the project, with `/` between directories                                                                                    |
| `scripts.assets.binding`           | The name of the storage zone the files go to. Left out, the name is made from the account and the script's name                                                                                            |
| `scripts.assets.uploadMode`        | How the storage zone is brought to the directory: `"in-sync"`, the one mode there is (also when left out)                                                                                                  |

Every key is optional; an `engine` must say its `kind`, and `assets` its `directory`. `name` and `type` are used only to create a script: beside an `id` they are checked and nothing more, and changing `name` does not rename the script. A key the section does not have is refused. `version` is required beside a `scripts` section.

An entry of `pullZones` has an `id`, a `name`, or both. With an `id` the zone is the one the id names, and a `name` beside it is a label for the reader: it is not sent and not compared. With a `name` alone the entry is a zone to create under that name, by the next deploy with `assets`, which writes its id into the entry. No id is listed twice, and no name twice among the entries that have no id. `pullZones` without `assets` is accepted and nothing is done with it: it is the record of the script's zones. Only `deploy` acts on the two keys. `create` writes `pullZones` into a section that lists none and does nothing with `assets`; every other command that reads the section checks them and nothing more. What a deploy does with them is in [the `deploy` entry](#bunny-scripts-deploy), under "Static assets".

**Which script a command acts on.** `show`, `stats`, `delete`, `deploy` and every `env`, `deployments` and `domains` command need a script. When the nearest `bunny.jsonc` has a `scripts` section, each of them finds it in this order:

1. The id you typed (`[id]` or `--id`). Nothing in the project is written and no link is read. `delete` is the one exception: see its entry.
2. `scripts.id`.
3. When the section has no `id`: the script that `.bunny/script.json` names, in the directory of that `bunny.jsonc` and nowhere else. Its id is moved into the file (see "A link beside the file" below).
4. When nothing names a script, the command asks, creates or fails, depending on the command (see "When nothing names a script" below).

`list` does not read the section. `link` reads and writes the `bunny.jsonc` of the working directory alone, as `create` does: it records the script there, and refuses beside a section that names a script unless `--id` names that same script, when it writes nothing (see [`bunny scripts link`](#bunny-scripts-link)). `init` writes the `bunny.jsonc` of the project it makes and no other; it reads the ones below the project to name those that hold a template's records, and looks for one above (see [`bunny scripts init`](#bunny-scripts-init)). `create` reads the `bunny.jsonc` of the working directory alone, never one above: it records the new script there, takes its default name and type from a section that names no script, and refuses beside a section that names one (see [`bunny scripts create`](#bunny-scripts-create)).

A `bunny.jsonc` without a `scripts` section (one that only holds `app` or `sites`), and a directory with no `bunny.jsonc` above it, change nothing: the script is the id you typed, else the one the nearest `.bunny/script.json` names, and none of these commands creates a file or a section, except to remember a script picked at the picker (see [`bunny scripts stats`](#bunny-scripts-stats)). `create` and `link` make the file or add the section; `init` makes or fills the file of the project it makes.

Once `scripts.id` is set, none of these commands uses a link. A `.bunny/script.json` that an earlier version of `bunny scripts link` wrote for another script is passed over: the command acts on `scripts.id`. A link nearer to the working directory than the file is not read either: from `packages/b/` with a link there and a `bunny.jsonc` with a `scripts` section at the top of the repository, the script is the one the top file names, or, when it names none, the command goes on from step 3 with the top file: the link beside it, then step 4.

**A link beside the file is merged into it.** When the section has no `id` and `.bunny/script.json` in the directory of that `bunny.jsonc` names a script, the command writes the id into `bunny.jsonc` as `scripts.id`, removes the link file, and goes on with that script. Every command of the list above does this except `delete`. The ones that only read (`show`, `stats`, `env list`) do it too, with no flag and no question:

```bash
bunny scripts show
# ✓ Wrote scripts.id 12345 to bunny.jsonc and removed .bunny/script.json. Commit bunny.jsonc.
```

- Only the id is written, as `deploy --force` writes it (see `bunny scripts deploy`). Only `.bunny/script.json` is removed: `.bunny/` and what else it holds stay.
- **The merge moves one developer's linked script into the committed file.** `.bunny/` belongs to one checkout; `bunny.jsonc` is read by everyone who uses the repository. Check the id before you commit the file.
- After a merge the section names a script, so `bunny scripts create` refuses in that directory: pass `--no-link`, or create from another directory.
- `show`, `stats` and the `env`, `deployments` and `domains` commands check the login first: logged out, they read and write nothing in the project. `deploy`, and only `deploy`, merges before it checks its file and the login, so a deploy that then fails (the file is missing, you are logged out) has already written the id and removed the link.
- The write and the removal are finished together: a Ctrl-C between them waits for both. If the process is killed between them, both the id and the link are left; the next command reads `scripts.id` and does not look at the link.
- A `.bunny/script.json` that names no script (it holds only the type, as `bunny scripts init` wrote it before it recorded projects in `bunny.jsonc`, or it is not JSON) is not a link. It is left as it is, and the command goes on as in step 4. `bunny scripts create` removes such a file once it has recorded its script in the `bunny.jsonc` beside it; `bunny scripts link`, and the picker's offer outside a configured project, remove the working directory's `.bunny/script.json`, whatever it holds, once they have written `bunny.jsonc` there; and `bunny scripts init` removes one that the template's install wrote, once it has recorded the project. No other command removes one.

A merge that cannot be finished does not fail the command. It says what happened on stderr, in text mode and under `--output json`:

| What happened                                                    | What is printed                                                                                                                                   | The script used |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| The id was written and the link could not be removed             | `✓ Wrote scripts.id <id> to <path>. Commit it.` then `⚠ Could not remove <link> (<why>). It is no longer read: remove it.`                        | the link's      |
| The file names another script by then (two commands ran at once) | `⚠ <path> names script <found>, and <link> names script <id>. Using <found>; remove <link>.`                                                      | **the file's**  |
| A comment is where the id would go                               | `⚠ Could not add scripts.id to <path>: a comment is where it would go. Add "id": <id> to the scripts section by hand; <link> is used until then.` | the link's      |
| The system refused the write                                     | `⚠ Could not write scripts.id to <path> (<code>). Check the file, then add "id": <id> to the scripts section by hand; <link> is used until then.` | the link's      |

`<path>` and `<link>` are the two files as they read from the working directory (`../../.bunny/script.json` from two directories below). `<code>` is the system's code (`EACCES`). `<why>` is that code, or one of `it is a symbolic link`, `.bunny is a symbolic link`, `it is not a file`, `it is larger than 64 KiB`. The last two warnings are printed on every run until the id is in the file. A write the system cuts short can leave `bunny.jsonc` damaged, which is why the last one says to check it.

**A link beside the file that cannot be used stops the command.** When the section has no `id` and no id is typed, a `.bunny/script.json` beside the file that is there and is not a plain file in a plain `.bunny/` directory is never treated as "no link": the command exits 1, and `deploy --force` creates nothing. The error is one of:

- `<link> cannot be used: it is a symbolic link.`
- `<link> cannot be used: .bunny is a symbolic link.`
- `<link> cannot be used: it is not a file.` (a directory, a pipe, a device)
- `<link> cannot be used: it is larger than 64 KiB.`
- `Could not read <link> (<code>).` when the system refuses the read.

Each comes with the hint `Remove it, or set scripts.id in <path>.` A project whose `.bunny` is itself a symbolic link fails this way until `scripts.id` is set. A `.bunny` that is a plain file holds nothing: that is no link.

**When nothing names a script.** The section has no `id`, there is no link beside the file, and no id is typed:

- `show`, `stats`, `env list`, `env set`, `env remove`, `env pull`, `env push`, `deployments list` and `deployments publish`, in a terminal, list your scripts and ask you to pick one. After the command's own output they ask `Write scripts.id <id> to <path>?`. `--link` answers yes and `--no-link` answers no. On yes: `✓ Wrote scripts.id <id> to <path>. Commit it.` When the id cannot be written the command has still done its work and exits 0, with one of: `⚠ Could not add scripts.id to <path>: a comment is where it would go. Add "id": <id> to the scripts section by hand.`, `⚠ Could not write scripts.id to <path> (<code>). Check the file, then add "id": <id> to the scripts section by hand.`, or, when another command wrote an id in the meantime, `⚠ <path> now names script <found>; it was not changed.`
- The same commands without a terminal fail with `A script is required.` Under `--output json` they ask nothing and fail with `<path> names no script.` and the hint ``Set scripts.id in it, or pass an id; `bunny scripts list` shows the ids.`` (`pass --id` on `env set`, `env remove` and `env push`).
- The `domains` commands and `delete` have no picker: they fail with `<path> names no script.` and that hint in every mode.
- When the section has a `name` (as `bunny scripts init` writes it), the sentence says so: `<path> names no script: it has scripts.name "<name>" and no scripts.id.` Every command above but `delete` then has the hint ``Run `bunny scripts create` in <directory> to create it and write its id, or set scripts.id in <path>, or pass an id; `bunny scripts list` shows the ids.`` (`pass --id` on `env set`, `env remove` and `env push`), where `<directory>` is the directory of `<path>`, or `this directory` when it is the working directory: `create` writes only the working directory's file. `delete` keeps the hint above.
- `deploy` fails with `<path> names no script.` when the section has no `name`. With a `name` it creates the script under `--force`, and without `--force` says what it would create and stops (see `bunny scripts deploy`).

**The nearest `bunny.jsonc` is the one used.** The file is looked for in the working directory and then in each directory above it, and the nearest one is used, whether or not it has a `scripts` section. Two things follow:

- A `bunny.jsonc` at the top of a repository decides the script of every directory below it that has none of its own. When the script comes from a file that is not in the working directory, the command names the file on stderr: `Using ../bunny.jsonc (script 12345)`, or `Using ../bunny.jsonc` with no id when the script comes from a link beside that file. `deploy` reads the file whatever is typed, so from a directory below it prints the line whenever it has a script to deploy to or to create: with the id when the file names the script, with no id when the id was typed (the file typed too or not), when the script is to be created or when it comes from a link. A file above that names no script, with no id typed, gives the failure alone. `deploy --verbose` prints the file's path in every case.
- A nearer `bunny.jsonc` without a `scripts` section hides one further up that has it.

**`--config <path>` (`-c`) names the configuration file instead.** Every command that reads or writes the file (all but `list`, `docs` and `init`) takes the flag. The file is the project's configuration, whatever its name. Its path is relative to the working directory.

```bash
bunny scripts deploy -c apps/api/scripts.jsonc
# ℹ Using apps/api/scripts.jsonc (script 12345)
# …
```

- **Only that file is read.** No other `bunny.jsonc` is read, in the working directory or above it. No `.bunny/script.json` is read, merged or removed. The exception is `delete`, which removes the one beside the file when it names the deleted script.
- **Keys that are paths** (`scripts.main`, `scripts.assets.directory`) are relative to the file. A path you type is relative to the working directory, and so is the configuration file's path in every message. Where that path holds a character that is not seen, or one that changes how a line reads, messages print it escaped and in double quotes (`"apps/a\u{200b}b/x.jsonc"`), as they do the `.env` that `env pull` writes beside it and the records `delete` removes; only `--output json` keeps the path unescaped.
- **A missing file stops every command that reads it**, an id typed included: `✖ apps/api/scripts.jsonc does not exist.` `create` and `link` make it, by that name, when its directory exists. No directory is made.
- **`env pull`** writes `.bunny/.env` in the file's directory. Two files in one directory (`staging.jsonc`, `production.jsonc`) pull into the same `.bunny/.env`.
- **`create --domain` with `--config`** sets the domain up but does not remember its DNS zone in `.bunny/dns.json`.
- **Remedies carry `--config`.** A path holding a space or a shell character is quoted for a POSIX shell, and a relative path starting with `-` is written `./-…`. A path holding a character that is not seen is printed escaped and in single quotes: pasted, nothing in it runs, and it names no file, so the command stops on a file that is not there. A path quoted for a POSIX shell may need other quoting in `cmd.exe` or PowerShell. A remedy that names `<other id>` asks you to fill it in.
- **A file of another name configures `bunny scripts` alone.** `bunny apps` and `bunny sites` read only a file named `bunny.jsonc`. A `bunny scripts` command run without `--config` uses the nearest `bunny.jsonc`, and says so on stderr when that file is in a directory above (`ℹ Using ../../bunny.jsonc (script 12345)`).

`scripts.id` is committed with the file, and an id belongs to one account: everyone who runs a command from the repository, a CI job included, acts on that script with their own credentials. With another account the command fails, or reaches a script of that account that happens to have the same id.

When the script that the file names does not exist, the error says where the id is: `Edge Script 12345 not found.` with the hint `<path> names it as scripts.id. Correct or remove it there.` An id you typed gets the first sentence alone.

**A `bunny.jsonc` that cannot be used stops a command that needs it.** That is every command of the list, and `deploy` always. `link` refuses such a file in the working directory, with or without `--id`, a blank one included, and so does `create` unless `--no-link` is passed (see their entries). A file cannot be used when it is:

- a file that does not parse (comments, trailing commas and a byte-order mark are fine; an empty file, or one of white space and comments, is a file with no section, except to `link`, and to `create` without `--no-link`, which refuse one in the working directory: they cannot add a section to it);
- an invalid `scripts` section: the error lists each issue on its own line (under `--output json`, in `hint`), the first twenty when there are more;
- a file that is there and cannot be read.

For a file that does not parse or cannot be read, the command cannot know whether it holds a `scripts` section, so it stops in every project. With an id typed, a file that cannot be used is passed over by every command that takes only the script from it (`show`, `stats`, `delete` and the `env`, `deployments` and `domains` commands): the command acts on the script you named and touches nothing of the project, as it did before these commands read the file. `deploy` also takes its file from `bunny.jsonc`, so it stops on such a file whatever is typed. `show`, `stats` and the `env`, `deployments` and `domains` commands check the login before they read the file, so logged out they say that first.

**Whose file it is, is not checked.** A `bunny.jsonc` is read whoever it belongs to, here or in a directory above. It chooses the script that `env set` writes to and that `delete --force` deletes. It can also be written: a merge and the picker's offer add `scripts.id` (outside a configured project the offer makes the working directory's file, or adds the section to it, as `link` does), `delete` removes it, `create` and `link` add the section or its missing keys, `init` writes the section of the project it makes, and `deploy --force` can have a script and a pull zone created on your account under the name the file chooses, with the file it chooses uploaded. `create` trusts the working directory's file in the same way: in a cloned repository, a `bunny.jsonc` whose section has a `name` or a `type` and no `id` chooses the name and the type of the script `bunny scripts create` makes on your account, and is the file the script is written into. A `pullZones` list with entries in such a section is kept: the new script's id is written beside pull zones the file chose, and the line `Pull zone <id> ("<name>"), linked to the new script, was not added to scripts.pullZones in <path>, which already has entries.` says that the script's own zone is not among them. The line `Using bunny.jsonc (scripts.name, scripts.type)`, printed before anything is created, is the sign that the file chose. A `bunny.jsonc` that is a symbolic link is written through by `create`, `link` and the picker's offer, out of the project included: the file it points at is the one changed, and the `Wrote` line names `bunny.jsonc`, not that file. `init` keeps what a template's `bunny.jsonc` says but for the template's account records and name (see its entry): the template's `type`, `main`, `engine` and `assets.directory` stay, and decide what the next `create` and `deploy` make and upload. A template's `bunny.jsonc` that is a symbolic link is refused by `init`, and nothing is written through it. `link`, and the picker's offer outside a configured project, write the script's name on bunny.net, when the section has none and can hold it. `link` fills a section a repository wrote as the offer does: its `main`, `assets.binding` and `pullZones` then apply to your existing script on its next deploy.

With `scripts.assets`, the file decides more, on the account of whoever runs `deploy`:

- **A directory is published.** Every file under `assets.directory` is uploaded to a storage zone and served by the listed pull zones. The directory must be inside the project and may not hold the deployed file; nothing else is checked about what it holds.
- **A storage zone is emptied.** `assets.binding` can name any storage zone of the account. The deploy removes from it every file that is not in the directory, names beginning with a dot aside. A zone that holds files and was never synced by a deploy is asked about first, and so is a sync that would remove everything; `--force` answers both.
- **A pull zone is re-pointed.** An `id` in `pullZones` can be any pull zone of the account. The deploy replaces its origin with the storage zone, and makes its two edge rules run the project's script, also when they ran another one. That is asked about first too, and `--force` answers it.

In a pipeline that runs `bunny scripts deploy --force`, a change to `bunny.jsonc` does all of this with no question. The lines on stderr say what was done. Run these commands in directories whose parents you trust, and review changes to `bunny.jsonc` as you review code.

**`init`, `create` and `link` write the section.** `bunny scripts init` records the project it makes in that project's `bunny.jsonc`, with `scripts.name` and `scripts.type`, and with `--deploy` the script's id and its pull zone too; it writes no `.bunny/script.json` (see [its entry](#bunny-scripts-init)). `bunny scripts create` records its script in the `bunny.jsonc` of the working directory and writes no `.bunny/script.json` (see [its entry](#bunny-scripts-create)). `bunny scripts link` records the script it links in the `bunny.jsonc` of the working directory and writes no `.bunny/script.json` (see [its entry](#bunny-scripts-link)). So `init` without `--deploy` and then `create`, run in the project `init` made, end with a `bunny.jsonc` that names a script named after the directory. A project made by an earlier `init` may still hold a type-only `.bunny/script.json`: `create` removes it once it has written `bunny.jsonc`.

#### `bunny scripts init`

Create a new Edge Script project from a template.

```bash
# Interactive wizard
bunny scripts init

# Non-interactive, no GitHub Actions workflow
bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy

# Non-interactive, keep the GitHub Actions workflow
bunny scripts init --name my-script --type standalone --template Empty --github-actions --deploy

# Use a custom template repo (GitHub owner/repo shorthand)
bunny scripts init --repo owner/my-template

# Use a custom template repo (full git URL)
bunny scripts init --template-repo https://github.com/owner/my-template

# Scripted, from a custom template: install its dependencies without the question
bunny scripts init --name my-script --repo owner/my-template --install --output json
```

| Flag                        | Description                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--name`                    | Project directory name                                                                                         |
| `--type`                    | Script type: `standalone` or `middleware`                                                                      |
| `--template`                | Template name                                                                                                  |
| `--template-repo`, `--repo` | Git repository URL or GitHub `owner/repo` shorthand to use as template                                         |
| `--github-actions`          | Keep the template's GitHub Actions workflow (use `--no-github-actions` to remove it)                           |
| `--deploy`                  | Create script on bunny.net after scaffolding                                                                   |
| `--skip-git`                | Skip git initialization                                                                                        |
| `--skip-install`            | Skip dependency installation                                                                                   |
| `--install`                 | Install the template's dependencies without asking, which runs its install scripts (`--no-install` skips them) |

When `--repo` / `--template-repo` is given without `--type`, the script type is the template's `scripts.type` when its `bunny.jsonc` has one, else `standalone`. That type is the document's `Type`, the kind `--deploy` creates, and the kind every later `create` and `deploy --force` makes from the file.

Without `--name` the command is a wizard and asks for every choice a flag does not make. With `--name` it asks only for what it cannot default: the type, and, for a custom template repository, whether to install its dependencies. Installing runs the template's install scripts, so a custom repository is installed only when you answer yes or pass `--install`; a template from the catalogue is installed without asking when `--name` is given, and asked about in the wizard. `--install` cannot be combined with `--skip-install`; `--no-install` is the same as `--skip-install`, and when both `--install` and `--no-install` are given the last one wins.

Under `--output json` nothing is asked: `--name` is required, and so is `--type` unless `--template-repo` is given. A custom repository is not installed unless `--install` is passed. The progress lines go to stderr and the document to stdout:

```json
{
  "Directory": "my-script",
  "Type": "standalone",
  "Template": "Empty",
  "GithubActions": false,
  "DependenciesInstalled": true,
  "Script": {
    "Id": 12345,
    "Name": "my-script",
    "Hostname": "https://my-script.example.b-cdn.net"
  }
}
```

`Template` is `Custom` for a repository. `DependenciesInstalled` is `true` only when an install ran and exited 0; `false` does not mean that no code of the template ran. `Script` is there only when `--deploy` created one. A creation that fails, or that cannot start because you are logged out, does not fail the command: the project is made, a warning says what happened, and the exit code is 0. A refusal to record the project, and a script created and not recorded, do fail it (see "When `init` fails" below).

`git` and the package manager are started without the CLI's credentials and addresses (`BUNNYNET_API_KEY`, `BUNNYNET_API_URL`, `BUNNY_API_KEY`, `BUNNYNET_STORAGE_URL`). A template that ships `.gitignore` as a symbolic link leading out of the project makes the command fail: nothing is written outside the project. A template's `.bunny` is removed with its git history, whether it is a directory or a symbolic link (what a link pointed at is left untouched), so it no longer fails the command.

**What `init` writes.** `init` records the project in `<dir>/bunny.jsonc`, after the install and before git. With no `bunny.jsonc` in the template, it makes one, with the default mode and no line:

```json
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "scripts": {
    "name": "my-script",
    "type": "standalone"
  }
}
```

The name is the base name of the directory (`--name apps/foo` gives `foo`), and the type is the one chosen. `init` writes no `.bunny/script.json`. With `--deploy`, the script is created under that name and recorded in the same file, with its id and its linked pull zone:

```
✓ Created script "my-script" (ID: 12345).
✓ Wrote the scripts section of my-script/bunny.jsonc (script 12345). Commit it: without it, deploy --force creates another script.
```

So `init` and then `bunny scripts create`, in the project, create a script named after the directory, and `bunny scripts deploy <file> --force` creates it from the section. When git runs, `.gitignore` still gains `.bunny/`.

**A template's `bunny.jsonc`** is kept, and the project is recorded in it. Every key is kept byte for byte, except these:

- `scripts.id`, `scripts.pullZones` and `scripts.assets.binding` name the template's own script, zones and storage zone, on its author's account. They are removed:
  - `⚠ Removed scripts.id (4101) from my-script/bunny.jsonc: it named the template's script.`
  - `⚠ Removed scripts.pullZones from my-script/bunny.jsonc: it listed 1 pull zone of the template's.`
  - ``⚠ Removed scripts.assets.binding ("template-assets") from my-script/bunny.jsonc: it named the template's storage zone; `bunny scripts deploy` derives one from the script's name.``

  An id is printed when it is a positive whole number, and a binding, escaped, when it is text; otherwise the line names the key alone (`Removed scripts.id from …`).

- `scripts.name` is replaced by the directory's name: `⚠ Replaced scripts.name in my-script/bunny.jsonc with "my-script" (the template's was "template-script").` Nothing is said when the two are equal. When the directory's name is not one the section can hold, the template's name is removed and none is written: `⚠ Removed scripts.name ("template-script") from <dir>/bunny.jsonc: the directory's name ("<name>") is not one bunny.jsonc can hold; left there, the template's would name the script.`
- `scripts.type` is added when the section has none, and kept when it has one. When the kind chosen with `--type` (or at the question) differs from it, one warning is printed before `Project created`, without a creation: ``⚠ my-script/bunny.jsonc keeps "type": "middleware" from the template: `bunny scripts create` and `bunny scripts deploy --force` create a middleware script from it. Set "type": "standalone" there to create a standalone one.``; and after `--deploy` created the script: `⚠ my-script/bunny.jsonc keeps "type": "middleware" from the template, though script 12345 was created as standalone. Set "type": "standalone" there so that the file says what the script is.`
- A template's `bunny.jsonc` with no `scripts` section gains one, as its last key, with `name` and `type`; it must have a `version` this CLI knows. `main`, `engine`, `assets.directory` and every block outside `scripts` (`app`, `sites`) stay as the template wrote them.

Two more lines can follow. When a directory above the project has a `bunny.jsonc`, it is no longer the nearest: `⚠ a/bunny.jsonc is not used in a/b: a/b now has its own bunny.jsonc.` When the template's install wrote a `.bunny/script.json` that names no script, it is removed: `✓ Removed my-script/.bunny/script.json: it named no script, and my-script/bunny.jsonc now records the project.` (when it cannot be removed, `⚠ Could not remove <link> (<why>). It is no longer read: remove it.`, and the exit code stays 0).

**Files below the project are named, not changed.** `init` changes only `<dir>/bunny.jsonc` and `<dir>/.bunny`. A `bunny.jsonc` or a `.bunny/script.json` in a directory below, as a template with one directory per worker has, is kept as the template wrote it, ids and zones included, and a command run in that directory or below it reads it. Each one that names a script, a pull zone or a storage zone's binding gets one warning after the record, and the exit code is unchanged:

```
⚠ my-script/worker/bunny.jsonc names script 4101 and 1 pull zone of the template's, and init did not change it: remove scripts.id and scripts.pullZones from it, and run `bunny scripts` commands from my-script, not from inside my-script/worker.
⚠ my-script/worker/.bunny/script.json names script 4101 of the template's, and init did not change it: remove it, and run `bunny scripts` commands from my-script, not from inside my-script/worker.
```

Removing the keys keeps the template's script and zones from being used there; the project's own script is reached only from `<dir>`.

The search goes 8 directories deep and looks in at most 10000 directories, nearest first. It does not enter `node_modules` or `.git`, follows no symbolic link, and reads no `bunny.jsonc` over 1 MiB and no `.bunny/script.json` over 64 KiB: such a file is not named, though a command run in its directory still reads it. It reads at most 8 MiB of files in all; past that it stops, and one more warning says so: ``⚠ Files below my-script were not all checked: init reads at most 8 MiB of them. Before running `bunny scripts` commands from inside a subdirectory, check that its bunny.jsonc and .bunny/script.json name nothing of the template's.`` Ctrl-C stops the search between two directories. A directory name the template chose is printed escaped, in quotes, when it holds a character that is not seen.

**A template is code you run.** Removing the template's records keeps a command run in the project's own directory from acting on the template author's script or zones by mistake (not one run in a directory below that has its own file, as above); it does not protect you from the template. The install runs the template's scripts, and an install can leave a process that changes files after `init` exits. A template's `bunfig.toml` (a `preload`) and its `.env` act in the next `bunny` command you run in the project, `--help` included: a `.env` can set `BUNNYNET_API_URL`, where your profile's key is then sent, or `BUNNYNET_API_KEY`. This is known and not fixed yet. Use templates you trust, and read a custom repository before you run `init` with it.

**When `init` fails.** Once the template is cloned, a refusal keeps the project: nothing is created on bunny.net and git does not run. Without `--skip-git`, a warning says so before the error: `⚠ Git was not initialized in my-script.` Every hint ends with what to run once the file is fixed: ``then run `bunny scripts create` in <dir>.``, or ``then run `bunny scripts create --type <kind>` in <dir>.`` when the file's `type` does not make the kind you chose (it differs, it is missing, or the file could not be read).

Where the edit can be made, the template's `scripts.id`, `pullZones` and `assets.binding` are removed even when the record is then refused, with their lines; a name that differs from the directory's is removed too. Where it cannot, nothing is written, and the error names them (`It names script 4101 of the template's.`) and the hint says to remove every one of them. When the file as left holds another `scripts.name` than the directory's, the hint adds `and set scripts.name to "<name>"`, or `… if it has another` when the file could not be read; a remedy that removes or replaces the whole file adds neither, and the remedy for a symbolic link names the `scripts.name` of the plain file that replaces it.

| The project's `bunny.jsonc`                                                                      | Error                                                                                                                                                                                                         | Hint, before the command to run                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A symbolic link, dangling or not                                                                 | `<dir>/bunny.jsonc is a symbolic link: init records only in a plain file.`                                                                                                                                    | `Remove it, or replace it with a plain file that holds no scripts.id, scripts.pullZones or scripts.assets.binding of the template's and whose scripts.name, if it has one, is "<name>"` (`… and no scripts.name` where the directory's name cannot be one) |
| Over 1 MiB                                                                                       | `<dir>/bunny.jsonc is over 1 MiB, the most init reads.`                                                                                                                                                       | `Shorten it, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template's`                                                                                                                                                         |
| Cannot be read: `EACCES`, `EPERM`; a directory (`EISDIR`) or not a file (`EINVAL`); another code | `Could not read <dir>/bunny.jsonc (<code>).`                                                                                                                                                                  | `Make <dir>/bunny.jsonc readable, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template's`; `Remove <dir>/bunny.jsonc`; `Fix it, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template's`        |
| Empty, or comments only                                                                          | `<dir>/bunny.jsonc holds no configuration.`                                                                                                                                                                   | `Remove it`                                                                                                                                                                                                                                                |
| Does not parse, holds no object, or its section is invalid                                       | `<dir>/bunny.jsonc cannot be used (<n> issues).` or `<dir>/bunny.jsonc is not a valid scripts configuration (<n> issues).`                                                                                    | the issues, one per line, then `Fix it`; for a file that does not parse or is nested too deep, `Fix it, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template's`                                                              |
| A key of `scripts` written twice, or `scripts` twice, beside an id, zones or a binding           | `<dir>/bunny.jsonc names <records> of the template's, which cannot be taken out (<path>: written more than once).`, or `(scripts: key "<key>" is written more than once)` for a key the section does not know | `Remove every <keys held> (the template's)`, and `write <path> once`, `write key "<key>" of scripts once` or `write scripts once` for another key                                                                                                          |
| A comment beside an id, zones or a binding                                                       | `<dir>/bunny.jsonc names <records> of the template's, which cannot be taken out (a comment is beside a key to remove).`                                                                                       | `Remove every scripts.id, scripts.pullZones and scripts.assets.binding (the template's)`, the keys it holds                                                                                                                                                |
| A section nested too deep to walk                                                                | `The scripts section of <dir>/bunny.jsonc is nested too deep for init to find the template's records in it.`                                                                                                  | `Remove the deep nesting and any scripts.id, scripts.pullZones or scripts.assets.binding of the template's`                                                                                                                                                |
| A comment beside `scripts.name`                                                                  | `scripts.name ("<old>") in <dir>/bunny.jsonc cannot be replaced with "<name>": a comment is beside it.`                                                                                                       | `Move the comment and set scripts.name to "<name>"`                                                                                                                                                                                                        |
| A comment beside `scripts.name`, and a directory's name the section cannot hold                  | `scripts.name ("<old>") in <dir>/bunny.jsonc cannot be removed: a comment is beside it.`                                                                                                                      | `Move the comment and remove scripts.name`                                                                                                                                                                                                                 |
| No section, and no `version` or one this CLI does not know                                       | `<dir>/bunny.jsonc has no version this CLI can add a scripts section under (<none, the version, or not text>).`                                                                                               | `Set "version": "2026-05-11" in it`; `Update the CLI` for a date this CLI does not know                                                                                                                                                                    |
| A comment where `name` or `type` would go                                                        | `<dir>/bunny.jsonc cannot take the project's script (a comment is where it would go).`                                                                                                                        | `Move the comment`                                                                                                                                                                                                                                         |
| Cannot be written                                                                                | `<dir>/bunny.jsonc cannot take the project's script (the file is read-only).`, or with the system's code                                                                                                      | `Make the file writable`                                                                                                                                                                                                                                   |
| None, and the directory cannot take one                                                          | `bunny.jsonc cannot be created in <dir> (<code>).`                                                                                                                                                            | `Make <dir> writable`; `Fix it` for another code                                                                                                                                                                                                           |
| Changed while `init` wrote it                                                                    | `<dir>/bunny.jsonc changed while init was recording in it.`                                                                                                                                                   | `Check it`                                                                                                                                                                                                                                                 |
| The install wrote a `.bunny/script.json` that names a script                                     | ``<dir> is linked to script <id> (<dir>/.bunny/script.json): the next `bunny scripts` command that needs a script writes that id into bunny.jsonc.``                                                          | `Remove <dir>/.bunny/script.json`                                                                                                                                                                                                                          |
| The install wrote a `.bunny/script.json` that cannot be read                                     | `Could not read <link> (<code>).` or `<link> cannot be used: <why>.`                                                                                                                                          | the link's own remedy                                                                                                                                                                                                                                      |

`<records>` names what the file holds, `script 4101`, `2 pull zones` and `storage zone "template-assets"`, in a list with commas and a last "and": `script 4101, 1 pull zone and storage zone "template-assets"`. Past ten, the rest are counted: `script 1, …, script 10 and 3 more`. For example:

```
⚠ Git was not initialized in my-script.
✖ my-script/bunny.jsonc names script 4101, 1 pull zone and storage zone "template-assets" of the template's, which cannot be taken out (a comment is beside a key to remove).
Remove every scripts.id, scripts.pullZones and scripts.assets.binding (the template's) and set scripts.name to "my-script", then run `bunny scripts create` in my-script.
```

With `--deploy`, the project is judged again before the login is checked and before anything is created, with the same rows, "the new script" in place of "the project's script", and one more: a file that has come to name a script, `<dir>/bunny.jsonc names script <id> already (scripts.id).`, with the hint ``If script <id> is not the project's, remove scripts.id from <dir>/bunny.jsonc, then run `bunny scripts create` in <dir>.`` So a logged-out `init --deploy` whose project cannot be recorded exits 1 with the refusal, not with the login's warning. A script created and then not recorded (the file changed or could not be written during the creation) gets `create`'s warning, which says what to do, then `✖ Created script "my-script" (12345), but could not record it in my-script/bunny.jsonc.` and `The script exists: do not create it again.`

| How `init` ends                                                          | Exit | stdout under `--output json`                              | In text, at the end                                                        |
| ------------------------------------------------------------------------ | ---- | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| Success, with or without a script                                        | 0    | `init`'s document; `Script` when one was created          | the type's warning when it applies, `Project created in <dir>`, `cd <dir>` |
| The creation failed, its answer could not be read, or you are logged out | 0    | `init`'s document without `Script`; the warning on stderr | the same                                                                   |
| A refusal to record the project, before or with `--deploy`               | 1    | the error document (`error`, `hint`); no `init` document  | none of these                                                              |
| A script created and not recorded                                        | 1    | the error document; the script's id is in `error`         | none of these                                                              |
| A bug in the CLI                                                         | 2    | the error document of an unexpected error                 | none of these                                                              |

After an exit 1, no custom domain is asked for, no browser is offered and no `SCRIPT_ID` is printed. Ctrl-C while the file is written, and while the script is created and recorded, waits for both to finish.

**Two effects beyond `bunny scripts`.** Since `init` leaves a `bunny.jsonc` in every project it makes, `bunny apps init` refuses in that project and in every directory below it, and `bunny apps` and `bunny sites` commands run inside the project no longer read a `bunny.jsonc` in a directory above it: the project's own file is the nearest. `bunny scripts create` has both effects too.

After creating the script on bunny.net, the interactive wizard also asks for an optional custom domain — the same DNS + HTTPS flow as `bunny scripts create` and `bunny scripts domains add`, including the offer to wire up the DNS record for you (after confirmation) when the domain is on Bunny DNS.

With `--github-actions`, git is initialized automatically, the template's `.github/` workflow is kept, and after creating the script you'll be shown the `SCRIPT_ID` to add as a GitHub repo secret. With `--no-github-actions`, the `.github/` directory is removed and git init is prompted (or skipped via `--skip-git`).

The `.changeset/` directory is always removed from the template — bunny scripts don't use it.

#### `bunny scripts create`

Create a new Edge Script on bunny.net (without scaffolding a project), and record it in the `bunny.jsonc` of the working directory. Use this when you have an existing project — for example, you ran `bunny scripts init` without `--deploy`, which leaves a `bunny.jsonc` whose section has the directory's name and the type and no id — and need a remote script before running `bunny scripts deploy`.

```bash
# Create, named by scripts.name of bunny.jsonc, else by the directory; recorded in bunny.jsonc
bunny scripts create

# Explicit name and type
bunny scripts create my-script --type middleware

# Skip the pull zone and leave bunny.jsonc untouched
bunny scripts create my-script --no-pull-zone --no-link

# Create and attach a custom domain
bunny scripts create my-script --domain shop.example.com
```

| Argument or flag   | Description                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[name]`           | Script name (default: `scripts.name` of `bunny.jsonc`, else the directory's name)                                                                       |
| `--type`           | Script type: `standalone` or `middleware` (default: `scripts.type` of `bunny.jsonc`, else the type `.bunny/script.json` remembers; asked in a terminal) |
| `--pull-zone`      | Create a linked pull zone (default: true). Use `--no-pull-zone` to skip.                                                                                |
| `--pull-zone-name` | Name for the linked pull zone                                                                                                                           |
| `--link`           | Record the new script in this directory's `bunny.jsonc` (default: true). Use `--no-link` to skip.                                                       |
| `--domain`         | Add a custom domain to the new script's pull zone (prompted when interactive)                                                                           |
| `--config`, `-c`   | Record the script in this configuration file instead of the working directory's `bunny.jsonc`. Not with `--no-link`                                     |

`--output json` prints `Id`, `Name`, `Type` (`standalone` or `middleware`), `Hostname`, `Linked` and `CustomDomain`, and asks nothing. `Linked` is `true` when `bunny.jsonc` was written. With `--domain` the domain is added and nothing more: no certificate, no wait. When it cannot be added the document gains `CustomDomainError` and the exit code is 1; the script exists all the same.

**What is written, and where.** `create` writes one file, the `bunny.jsonc` of the working directory, in one write, and no `.bunny/script.json`. A `bunny.jsonc` in a directory above is not written, gives no default and refuses nothing.

```bash
bunny scripts create my-script --type standalone
# ✓ Created script "my-script" (12345).
# ✓ Wrote bunny.jsonc (script 12345). Commit it: it is what names the script for deploy.
```

Both lines are on stderr, before the table on stdout.

- **No `bunny.jsonc` here: one is made**, with `$schema` and `version` first and the script's id, name, type and linked pull zone:

  ```json
  {
    "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
    "version": "2026-05-11",
    "scripts": {
      "id": 12345,
      "name": "my-script",
      "type": "standalone",
      "pullZones": [
        {
          "id": 67890,
          "name": "my-script"
        }
      ]
    }
  }
  ```

  The file has the default mode: it holds no secret and is meant to be committed. `main` is yours to add. When a `bunny.jsonc` above was the nearest until then, a warning says it no longer is: `⚠ ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.`

- **A `bunny.jsonc` with no `scripts` section** (one that holds `app` or `sites`) **gains the section**, as its last key. Nothing else of the text moves. The line is `✓ Wrote the scripts section of bunny.jsonc (script 12345). Commit it: without it, deploy --force creates another script.` The file must have a `version` this CLI knows: `create` never writes or changes the `version` of a file that is there.
- **A [`scripts` section](#the-scripts-section-of-bunnyjsonc) that names no script gains the keys it lacks**: `id`, and `name` and `type` when it has none, as its first keys, and `pullZones` as its last key. A `name` or a `type` the section has is left as it is, and so is a `pullZones` list that has entries: `⚠ Pull zone <id> ("<name>"), linked to the new script, was not added to scripts.pullZones in <path>, which already has entries.`
- The name written is the one you asked for, not the API's spelling of it. A name the section cannot hold is left out: `⚠ The script's name ("<name>") is not one bunny.jsonc can hold; scripts.name was left out.` With `--no-pull-zone`, or when the API answered no linked zone, no `pullZones` is written.
- A `.bunny/script.json` in the working directory that names no script (the type-only file `bunny scripts init` left before it recorded projects in `bunny.jsonc`, or one that is not JSON) is removed once `bunny.jsonc` is written, and the line says so: `✓ Wrote bunny.jsonc (script 12345) and removed .bunny/script.json. Commit bunny.jsonc: it is what names the script for deploy.` When it cannot be removed: `⚠ Could not remove .bunny/script.json (<why>). It is no longer read: remove it.` A link file in a directory above is never touched, and `.bunny/` itself stays.
- A `bunny.jsonc` that is a symbolic link to a file is written through: the file it points at gains the section. One that points at nothing is refused as a file that cannot be read (`Could not read bunny.jsonc (ENOENT).`), and nothing is made where it leads.

**`--no-link` records nothing.** No `bunny.jsonc` is read, made or changed, and none of the refusals below applies. The nearest `.bunny/script.json` is still read, for the script's type alone, and nothing is removed.

**The name and the type.** The name is the one typed, else `scripts.name` of a section that names no script, else the directory's name. The type is `--type`, else `scripts.type` of that section, else the type a `.bunny/script.json` remembers (beside a section, only the one in the working directory; otherwise the nearest), else the command asks in a terminal and fails without one (`Script type is required.`). When the section gives one of them, a line says so before anything is created:

```bash
bunny scripts create
# ℹ Using bunny.jsonc (scripts.name, scripts.type)
# ✓ Created script "site" (12345).
# ✓ Wrote the scripts section of bunny.jsonc (script 12345). Commit it: without it, deploy --force creates another script.
```

The line names only the keys a value was taken from. A flag wins over the section, which keeps its own value; a warning says when the two differ: `⚠ bunny.jsonc keeps "name": "site"; the script was created as "my-script".`, and the same with `"type"`.

**Where `create` refuses.** The directory is judged first: before any question, before the login is checked, and before anything is sent. A refusal creates nothing, changes no file and exits 1. `create` never asks whether to replace a link, and never replaces one.

| The working directory                                                                 | Error                                                                                                          | Hint                                                                                                                             |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| A `.bunny/script.json` names a script                                                 | `This directory is linked to script <id> (<link>).`                                                            | `Pass --no-link to create a script without recording it here, or run create in another directory.`                               |
| The section of `bunny.jsonc` has an `id`                                              | `bunny.jsonc names script <id> already (scripts.id).`                                                          | the same                                                                                                                         |
| `bunny.jsonc` has no section, and no `version` or one this CLI does not know          | `bunny.jsonc has no version this CLI can add a scripts section under (<none, the version, or not text>).`      | `Set "version": "2026-05-11" in it, or pass --no-link.`; for a date this CLI does not know, `Update the CLI, or pass --no-link.` |
| `bunny.jsonc` may not be read (`EACCES`, `EPERM`)                                     | `Could not read bunny.jsonc (<code>).`                                                                         | `Make bunny.jsonc readable, or pass --no-link.`                                                                                  |
| `bunny.jsonc` is a directory                                                          | `Could not read bunny.jsonc (EISDIR).`                                                                         | `Remove bunny.jsonc, or pass --no-link.`                                                                                         |
| `bunny.jsonc` cannot be read for another reason                                       | `Could not read bunny.jsonc (<code>).`                                                                         | `Fix it, or pass --no-link.`                                                                                                     |
| `bunny.jsonc` is empty, or holds only white space and comments                        | `bunny.jsonc holds no configuration.`                                                                          | `Remove it, or pass --no-link.`                                                                                                  |
| `bunny.jsonc` does not parse, or its section is invalid                               | `bunny.jsonc cannot be used (<n> issues).` or `bunny.jsonc is not a valid scripts configuration (<n> issues).` | the issues, one per line, then `Fix it, or pass --no-link.`                                                                      |
| `bunny.jsonc` cannot be written                                                       | `bunny.jsonc cannot take the new script (the file is read-only).`, or with the system's code                   | `Make the file writable, or pass --no-link.`                                                                                     |
| A comment is where the section or a key would go                                      | `bunny.jsonc cannot take the new script (a comment is where it would go).`                                     | `Move the comment, or pass --no-link.`                                                                                           |
| No `bunny.jsonc`, and the directory cannot take a new file                            | `bunny.jsonc cannot be created in this directory (<code>).`                                                    | `Make the directory writable, or pass --no-link.` for `EACCES`, `EPERM` and `EROFS`; otherwise `Pass --no-link.`                 |
| `.bunny/script.json` is there and may not be read (`EACCES`, `EPERM`)                 | `Could not read <link> (<code>).`                                                                              | `Make <link> readable, or remove it.`                                                                                            |
| `.bunny/script.json` cannot be read for another reason (a directory is there)         | `Could not read <link> (<code>).`                                                                              | `Remove <link>.`                                                                                                                 |
| Beside a section: `.bunny/script.json` is a symbolic link, not a file, or over 64 KiB | `<link> cannot be used: <why>.`                                                                                | `Remove <link>.`                                                                                                                 |
| Beside a section: `.bunny` is a symbolic link                                         | `.bunny/script.json cannot be used: .bunny is a symbolic link.`                                                | `Make .bunny a directory, or pass --no-link.`                                                                                    |

- Which link file counts is the family's rule: beside a `bunny.jsonc` here that has a `scripts` section, only `.bunny/script.json` in the working directory; otherwise the nearest one, here or in a directory above. So a link above refuses `create` in a directory with no section (`This directory is linked to script <id> (../.bunny/script.json).`), and refuses nothing beside a section. An explicit `--link` changes none of this.
- A `version` gets `Update the CLI` only when a newer CLI could have written it: text in the form of a date (`2999-01-01`) that this CLI does not know. Anything else (a word, a number, the known version written twice) is to be set in the file.
- A link file that may not be read can name a script, so it is to be made readable before it is removed. Once readable, it decides: `create` goes on when it names no script, and refuses with `This directory is linked to script <id> (<link>).` when it names one.
- A link file that cannot be read has no `--no-link` in its hint: `--no-link` reads it too, for the type, and fails on it. That failure is worded another way: `Could not read <the link's full path> (<code>).`, with no hint.
- A comment is in the way in two places. The section goes after the last key of the file, and `pullZones` after the last key of the section: a comment that follows that key on its line, with no comma between them, cannot be passed. And `id` goes at the section's opening line: a `/* comment */` that starts there and ends on a later line cannot take it.

**When the write fails after the creation.** The directory is checked before the script is created, so this needs something to change during the creation: the file is edited, removed or made by something else, or the disk fills. The script exists and nothing more is done: no custom domain, no browser offer, exit code 1. A warning on stderr says what to do, and the error follows, the same in every case:

```
⚠ Script "my-script" (12345) was created, and bunny.jsonc may be there, incomplete (ENOSPC). Replace it with: { "$schema": "./node_modules/@bunny.net/config/generated/schema.json", "version": "2026-05-11", "scripts": { "id": 12345, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 67890, "name": "my-script" }] } }
✖ Created script "my-script" (12345), but could not record it in bunny.jsonc.
The script exists: do not create it again.
```

The warning ends with why the file was not written and what to do:

- a file to make, and the system refused: `…and bunny.jsonc may be there, incomplete (<code>). Replace it with: <the whole file, on one line>`;
- a file to make, and the directory is gone: `…was not written (the directory is no longer there). Write it with: <the whole file, on one line>`;
- a section to add: `…was not written (<code>). Add to it: "scripts": { … }`;
- keys of a section: `…was not written (<code>). Add to its scripts section: "id": <id>, …`, with only the keys that were to be written;
- a file that is gone, where a section was to be added: `…was not written (the file is no longer there). Put bunny.jsonc back with "scripts": { … }`;
- a file that is gone, where keys of its section were to be written: `…was not written (the file is no longer there). Put bunny.jsonc back with "id": <id>, … in its scripts section.`;
- a file that appeared where one was to be made: `…was not written: a file of that name appeared during the creation and was left as it is. Set scripts.id to <id> in it, and "pullZones": [{ "id": <zone id> }].`;
- a file that changed: `…and bunny.jsonc changed during the creation. Set scripts.id to <id> in it, and "pullZones": [{ "id": <zone id> }].`;
- a file that came to name a script: ``…and bunny.jsonc names script <other id> now, and was left as it is. Script <id> is recorded nowhere: if it is not wanted, delete it with `bunny scripts delete <id>`.``

`<code>` is the system's (`EACCES`, `ENOSPC`). The clause about `pullZones` is there only when a zone was to be written; for a file that changed, only when the file as it then stands is known to list no pull zone: a list with entries is never to be set over, and a file that can no longer be read gets the id's clause alone. Under `--output json` the warning is on stderr and the error document on stdout. A write the system cuts short can leave a new `bunny.jsonc` empty or cut, which is why that warning says to replace it: the next `create` there refuses on it.

**Press Ctrl-C once and wait.** While the script is created and `bunny.jsonc` written, the first Ctrl-C waits for both to finish, prints what was created and written, and exits. If the API never answers, that wait lasts until the connection gives up. A second Ctrl-C ends the command at once and can leave a script whose id is written nowhere. The warnings that follow the `Wrote` line (a kept name or type, a pull zone not added, a link file not removed, a file above) are not printed after an interrupt.

**When the creation's answer is lost** (no network once the request was sent, a 5xx, an answer the CLI cannot read), a script may exist. A warning says so before the error, with `--no-link` too, and nothing is written: ``⚠ Script "my-script" may have been created: the API answered 500. Run `bunny scripts list` before creating it again.``

**After `create`.** The directory is a project with a `scripts` section: every command takes the script from `bunny.jsonc`, `bunny scripts deploy <file>` deploys to it, and `bunny scripts link` there refuses another script and writes nothing for this one. Nothing that reads `.bunny/script.json` finds the script. `bunny scripts delete` removes `scripts.id` and leaves the rest (see its entry). `bunny apps init` refuses wherever a `bunny.jsonc` is, in the directory or above, so it refuses in that directory and below; and `bunny apps` and `bunny sites` commands run in that directory or below no longer read a `bunny.jsonc` in a directory above it, since this one is now the nearest. `bunny scripts init` has the same two effects.

When run interactively, `create` also asks for an optional custom domain. If that domain is already in one of your Bunny DNS zones, it offers to add (or repoint) the DNS record for you — declining, or any record it would overwrite, always prompts first, and nothing is changed without confirmation. With the record in place, DNS is live on bunny's resolvers immediately, so it skips straight to issuing the free SSL certificate. Otherwise it prints the `CNAME` record to create and offers to wait while DNS propagates, issuing the certificate automatically once the domain points at bunny.net — the same flow as `bunny scripts domains add --wait`.

#### `bunny scripts deploy`

Deploy code to an Edge Script. Uploads code and publishes by default.

```bash
# Deploy and publish
bunny scripts deploy dist/index.js

# Deploy without publishing
bunny scripts deploy dist/index.js --skip-publish

# Deploy to a specific script
bunny scripts deploy dist/index.js 12345

# Deploy the script and the file that bunny.jsonc names
bunny scripts deploy

# The file from bunny.jsonc, to another script
bunny scripts deploy --id 12345
```

| Flag             | Description                                                                             |
| ---------------- | --------------------------------------------------------------------------------------- |
| `--skip-publish` | Upload code without publishing or syncing assets                                        |
| `--force`, `-f`  | Create the script `bunny.jsonc` names, and answer yes to what a deploy with assets asks |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                        |

A single argument is always the file, so `bunny scripts deploy 12345` looks for a file named `12345`; name a script without a file with `--id`.

The script and the file can come from [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc). The script is found as that section describes: the id you typed, else `scripts.id`, else a link beside the file, which is merged into it. The file is `scripts.main`, an argument winning over it. Without a `scripts` section the linked script is deployed and the file is required.

**A section with a `name`, no `id` and no link beside the file names a script to create.** `bunny scripts deploy --force` (or `-f`) creates it, with a linked pull zone as `bunny scripts create` does, writes its id into that `bunny.jsonc` as the first key of the section and its pull zone as `scripts.pullZones`, and deploys the code to it:

```jsonc
{
  "version": "2026-05-11",
  "scripts": { "name": "my-script", "main": "dist/index.js" },
}
```

```bash
bunny scripts deploy --force
# ✓ Created script "my-script" (12345).
# ✓ Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.
# ✓ Wrote pull zone 67890 to scripts.pullZones in bunny.jsonc.
```

- Without `--force` nothing is created: the command says what it would create and stops (exit 1). It never asks about the creation. `--force` where there is nothing to create creates nothing; in a project with `scripts.assets` it also answers the deploy's one question (see "Static assets" below). `deploy -f dist/index.js` is `--force` with that file.
- A `.bunny/script.json` in the directory of `bunny.jsonc` that names a script wins over the creation: its id is merged into the file and the code is deployed to that script, with or without `--force`. `bunny scripts create` and then `bunny scripts deploy`, run in the same directory, make one script: `create` writes `scripts.id` into that directory's `bunny.jsonc`, and the deploy reads it. A link in a directory below the file is not read.
- Before anything is created, the file to upload is read and `bunny.jsonc` is checked: it must be writable and able to take the id. A section whose opening line starts a `/* comment */` that ends on a later line cannot take it, and is refused. An upload that fails after the creation leaves the script, with its id in the file: deploy again, without `--force`. A file that can take the id and not the pull zone (a comment follows the last key of the section) does not stop the creation: a warning gives the entry to write by hand, `List it in scripts.pullZones as { "id": <id> }, in place of any entry that has its name and no id.`
- **Commit the file.** A script's name is not unique: `deploy --force` with a `name`, no `id` and no link beside the file creates another script and another pull zone every time it runs. Do not put `--force` in a pipeline that starts from a fresh checkout.
- Two things are added, each as one insertion: `"id": <id>` as the first key of the section, on a line of its own, or beside the first key when that key is on the section's opening line; then, when the creation answered a pull zone and the section lists none, `"pullZones": [{ "id": <id>, "name": <name> }]` as its last key. Nothing else of the text moves. The zone is written only once the id is, with `--skip-publish` and without `scripts.assets` too. A `pullZones` list that already has entries is left as it is, and a warning says the linked zone was not added to it. The file is read and written as UTF-8, so in a file that holds bytes that are not valid UTF-8 (an accent saved in another encoding, say) those bytes are changed as well: each becomes the replacement character.
- **Press Ctrl-C once and wait.** While the script is created and its id written, the first Ctrl-C waits for both to finish (several minutes if the API never answers: the wait ends when the connection gives up), prints what was created, and exits. A second Ctrl-C, or anything else that ends the process then, can leave a script whose id is written nowhere.
- When the id could not be written, the error gives it: add `"id": <id>` to the section by hand. When the script has a linked pull zone and the section lists none, the hint gives the zone's entry too, `"pullZones": [{ "id": <zone id> }]`: it was not attempted, and without it a deploy with assets creates another pull zone. When the API's answer was lost (no network, a 5xx), a warning says a script may have been created: check `bunny scripts list` before deploying again. A write the system cuts short can leave the file damaged; the error says to check it.

Without `scripts.id`, without a link beside the file, without `scripts.name` and without an id, the command stops with `<path> names no script.` and the hint `Set scripts.id in it, or set scripts.name and pass --force to have the script created, or pass --id. A link is read only from the directory of that file.`

`deploy` reads `bunny.jsonc`, and merges a link beside it, before it checks the file to upload and the login. A deploy that fails on one of those has already written `scripts.id` and removed the link.

A `scripts.main` that names a directory, something that is not a file, a file that cannot be read, or a file that is not there, stops the deploy with an error that names the key.

After publishing, the live URL and any custom domains are printed. A pull zone whose hostnames cannot be read gives a warning; when no address could be read at all, the default hostname of the script's first pull zone is printed instead. Under `--output json` the command prints `{ "Id": …, "File": …, "Published": … }` and no address. A deploy that created its script adds `"Created": { "Id", "Name", "Type", "Hostname", "ConfigFile" }`: the name the API answered, the address of the new pull zone (`null` when there is none), and the file the id was written to. No key says that the pull zone was written to the file. A deploy with assets prints other lines and more keys: see below.

**Static assets.** With `scripts.assets` in the section, `deploy` also puts the files of a directory in a storage zone and makes the script's pull zones serve them. A request for a path that is a file is answered with the file; a path that is no file, and every `POST`, is answered by the script.

The pull zones are those `scripts.pullZones` lists. A pull zone the script already has is used only when the file lists it: to serve the assets from it, with its custom hostnames, list it by its id before the first deploy. With no list, a deploy to a script that exists creates a new pull zone beside the one the script has, and a custom domain on that one goes on serving the script alone, without the assets.

```jsonc
{
  "version": "2026-05-11",
  "scripts": {
    "id": 12345,
    "main": "dist/index.js",
    "assets": { "directory": "./public" },
  },
}
```

```bash
bunny scripts deploy
# ℹ This deploy, from bunny.jsonc:
#   creates storage zone "sz-1a2b3c4d-my-script"
#   creates pull zone "my-script" and writes its id to bunny.jsonc
# ? Go ahead?
# ✓ Created storage zone "sz-1a2b3c4d-my-script".
# ✓ Assets: 12 uploaded, 0 removed, 0 unchanged.
# ✓ Created pull zone "my-script" (67890).
# ✓ Wrote pull zone 67890 to scripts.pullZones in bunny.jsonc.
# ✓ Pull zone 67890: rule 404 added (script 12345).
# ✓ Pull zone 67890: rule POST added (script 12345).
# ✓ Code uploaded.
# ✓ Deployment published.
# ℹ Live at: https://my-script.b-cdn.net
```

What a deploy with assets does, in order:

1. **Before the login, with nothing sent.** The two keys are checked. The assets directory is judged: it must be a directory inside the project, reached through no symbolic link, and it may not be or hold the directory of the file that is deployed. The deployed file is judged by where it really is: reached through a symbolic link, or typed in another case on a case-insensitive file system, it is refused all the same when it is really inside the directory (`scripts.assets.directory in <path> holds the script's own file (<file>).`). A hard link is not detected: when the deployed file is a second name, outside the directory, of a file inside it, the deploy goes on and that file is uploaded as an asset too. `BUNNYNET_STORAGE_URL` and the API address are checked (see `BUNNYNET_STORAGE_URL` below). When the deploy would create a pull zone, `bunny.jsonc` must be writable and able to take its id. Each refusal comes before the login, and before the refusal that a script to create needs `--force`.
2. **It reads, and writes nothing**: the script, the storage zone of that name if the account has one, each listed pull zone that has an id, the directory's files and the storage zone's.
3. **It asks one question**, when something would be created or something that exists would be changed (below). A script that `--force` creates is created before this step, as without assets.
4. **The storage zone** is created when the account has none of that name, in region `DE` with no replication.
5. **The files are synced.** A zone created in step 4 is read here: its marker first, then, once the directory is walked, its files. While storage refuses the new zone's password, the read is made again, up to ten reads in all with 31 s of waiting between them, and one line on stderr says so (`ℹ Storage zone "<name>" does not accept its password yet. Trying again for up to 31s.`). Any other failure stops the deploy at once. A marker, `.bunny/assets.json`, is written in the zone unless it is there for this script already. Each file that is not in the zone with the same length and SHA-256 is uploaded. The zone is listed again, and only when it shows every uploaded file as sent are the stored files that are not in the directory removed.
6. **Each pull zone, in the file's order.** An entry with a `name` and no `id` is created and its id written into the entry. With no list at all, one pull zone named after the script is created and written as `scripts.pullZones`. Then the zone's origin is set to the storage zone when it is not already, and two edge rules are added or updated: one runs the script when the storage zone has no file for the path (a 404), one runs it for every `POST`. No rule is ever deleted.
7. **The code is uploaded and published**, as without assets.

The first failure stops what follows it. When the sync fails, no pull zone is touched and no code is uploaded. When a pull zone fails, the ones after it are not tried and no code is uploaded. A second deploy picks up where the first stopped: it uploads only the files that differ, and a zone that was created is found again.

**The names.** The storage zone is `assets.binding`: used when the account has a zone of that name, created when it has none. With `binding` left out, the name is `sz-`, eight hexadecimal characters taken from a hash of the account's id (which the deploy then reads), a hyphen, and the script's name in lower case with every run of characters outside `a-z0-9` replaced by one hyphen, cut to 40 characters. A pull zone created with no list is named with that last part alone. Two scripts whose names differ only outside `a-z0-9` get one storage zone name, and the second one's deploy is refused by the marker (below): set `assets.binding`.

**The one question.** It is asked at a terminal, once, before the first write of the assets. The lines above it say what the deploy would do, each only when it applies. These are all of them; no one deploy prints them all:

```
ℹ This deploy, from bunny.jsonc:
  creates storage zone "site-assets"
  creates pull zone "my-site" and writes its id to bunny.jsonc
  syncs storage zone "site-assets", which is not marked for this script: 1 to upload, 1 to remove
  removes all 2 files of storage zone "site-assets" and uploads none
  makes pull zone 67890 ("my-site") serve from storage zone "site-assets", replacing its origin
  makes the 404 rule of pull zone 67890 ("my-site") run script 12345 where it runs script 54321
? Go ahead?
```

- A no prints `Cancelled.` and exits 0: nothing was created or changed.
- `--force` answers yes. The same lines are printed on stderr, in text mode and under `--output json`, and nothing is asked.
- With nobody to ask (no terminal, or `--output json` even at a terminal) and no `--force`, the lines are printed and the deploy is refused, exit 1, with nothing done: `This deploy needs a confirmation.` and the hint `Pass --force to go ahead.`
- When no line applies nothing is printed and nothing is asked, with or without `--force`: a second deploy of an unchanged project asks nothing, and so does one that only uploads and removes some files.
- A deploy that creates its script is never asked: the creation needs `--force`, which answers this question too. With `binding` naming a zone that holds files, they are removed with no pause; the lines on stderr are the record.
- In a pipeline, leave `--force` out. Once the zones exist and their ids are committed in `bunny.jsonc`, a deploy asks nothing; one that would create or re-point something fails there, with the lines that say what, instead of doing it unseen.
- A pull zone is named by its id and by the name the API has for it, never by the label in the file. When the two differ a warning says so: `⚠ scripts.pullZones[0] names pull zone 67890 "marketing-site"; the API calls it "my-site".`

Two things are refused, `--force` or not, before the directory is read: a storage zone whose marker names another script (`Storage zone "<name>" holds the assets of another script.`), and one that holds something else at the marker's path (`Storage zone "<name>" has a marker (.bunny/assets.json) that could not be read.`). The hints say to set `assets.binding` to another name, or to delete `.bunny/assets.json` from the zone when the zone is meant for this script. With another script's id typed, the first reads otherwise (see `deploy --id <other>` below). The marker says which script synced last, not who owns the zone.

**What is uploaded, and what is not.**

- Every file under the directory, at the same path in the zone, except what has a name that begins with a dot: `.env`, `.git`, `.DS_Store`, and everything under a directory so named. `.well-known` is the one exception and is uploaded. The same rule holds in the zone: what is stored under a dot name is never listed, counted or removed, the marker included.
- A symbolic link anywhere under the directory stops the deploy before any file is sent, with `<path> is a symbolic link.` and the hint `Assets are not followed through links.` The directory is walked once the storage zone exists, so on a first deploy a link among the assets is refused after `--force` (or your yes) has already created the storage zone: the zone is left empty in the account, and the next deploy finds and uses it. **A hard link is walked as the file it is**: a hard link to a file outside the project is uploaded.
- A directory of more than 10000 files is refused, and so is a name storage cannot hold (a control character, a backslash).
- A stored file is kept, with a warning, when removing it could take a file just uploaded: one whose name differs from an uploaded file's only by case or Unicode form, and one whose name is now a directory of uploaded files. Remove those by hand.

**Under `--output json`** the document gains three keys:

```json
{
  "Id": 12345,
  "File": "dist/index.js",
  "Published": true,
  "PullZones": [
    {
      "Id": 67890,
      "Name": "my-script",
      "Hostname": "https://my-script.b-cdn.net",
      "Created": true,
      "OriginChanged": false
    }
  ],
  "StorageZone": {
    "Id": 4321,
    "Name": "sz-1a2b3c4d-my-script",
    "Created": true
  },
  "Assets": {
    "Synced": true,
    "Uploaded": 12,
    "Removed": 0,
    "Unchanged": 0,
    "NotRemoved": []
  }
}
```

`PullZones` holds the zones set up, in the file's order: `Name` is the API's name, `Hostname` the zone's address as a URL, `Created` whether this deploy created the zone, `OriginChanged` whether it replaced the zone's origin. The linked zone of a script that the same run created is `"Created": false, "OriginChanged": true`. A rule that was added or taken over is in no key: it is on stderr. `Assets` has three forms: left out when the section has no `assets`; `{ "Synced": false }`, with no `PullZones` and no `StorageZone`, when the assets were not synced (`--skip-publish`, or a new script that has no pull zone); and the five keys above. `NotRemoved` holds the paths of the stored files that could not be removed, whole, and is `[]` when there are none. Every line above is on stderr.

**Where it is live.** With assets, one `Live at:` line is printed per pull zone set up, on stderr, and none under `--output json`, where `PullZones` has each address. Custom hostnames, and a linked pull zone that the file does not list, are not printed: `bunny scripts domains list` shows them.

**When removals fail**, everything else is done: the pull zones are set up and the code is published. The command then exits 1. Under `--output json` it prints the result document, not an error document, with the paths in `Assets.NotRemoved`. The last lines on stderr, in both modes, are:

```
✖ 1 file could not be removed from storage zone "site-assets":
"old.css"
ℹ Deploy again to remove it.
```

With several files the last line is `Deploy again to remove them.` At most twenty paths are listed, then `… and <n> more`; `NotRemoved` holds all of them. A file that was not removed is still served.

**Other failures, and what each leaves.** What a failure leaves behind is said in a warning before the error, so that it is read whatever the error is.

- Storage fails on a zone this deploy created, before any file is sent (its password still refused after the last attempt, an error status, no answer, or an answer that cannot be read): the hint is `Deploy again: a zone of that name is found and used.` The zone stays, empty (`Created storage zone` said so when it was made), and the next deploy uses it. A zone that existed before the deploy gets no such hint.
- An upload fails, or an uploaded file is not in the zone as sent: the paths are listed, `<n> of <m> files were not uploaded; nothing was removed.`, no pull zone is touched and no code is uploaded. The storage zone stays, marked for the script.
- A pull zone cannot be created or set up: `⚠ The assets are synced; no code was uploaded.`, then which zones were set up before it and how far this one got. A zone that was created is in the file by then.
- A zone may exist that the CLI could not read (the API answered an error or nothing to its creation): `⚠ Storage zone "<name>" may have been created. Deploy again: a zone of that name is found and used.`, or `⚠ Pull zone "<name>" may have been created. Look for it on the dashboard; if it is there, add its id to scripts.pullZones in <path>.` A pull zone is never looked for by name, so one that exists and is not listed is created again under a name the API may refuse.
- A pull zone was created and its id could not be written: a warning gives the entry to write, `List it in scripts.pullZones as { "id": <id> }, in place of any entry that has its name and no id.`, and the deploy goes on.
- An entry's id that the account has no pull zone under: `Pull zone <id> (scripts.pullZones[<n>] in <path>) was not found.` with the hint `Remove the entry, or correct its id.`
- The publish fails after a sync: `⚠ The assets are synced and the code is uploaded.`, and the hint is `Deploy again.`
- The API cannot be reached while a pull zone is set up, for the code's upload or for the publish, after a sync: the error is `An unexpected error occurred.`, which has no hint in text, so the warning that says what was done ends with `Deploy again.`: `⚠ The assets are synced; no code was uploaded. Deploy again.`, or `⚠ The assets are synced and the code is uploaded. Deploy again.` for the publish. A pull zone's creation that the API could not be reached for is the case above, with its own warning: look on the dashboard before deploying again.

**`--skip-publish` with assets** uploads the code and touches nothing else: no zone is read, created or changed, no file is uploaded or removed, nothing is asked, and nothing of the assets is checked, so an assets directory a deploy would refuse passes. One line says so, `⚠ Assets not synced: --skip-publish.`, and the document has `"Assets": { "Synced": false }`.

**`bunny scripts deployments publish` never syncs assets.** Publishing an earlier release brings back that release's code. The files in the storage zone stay those of the last deploy.

**`deploy --id <other>` with assets** deploys the project's files for the script you typed, and what happens depends on `assets.binding`. With `binding` set, the storage zone is as a rule marked for the project's script, and the deploy is refused: `Storage zone "<name>" is marked for a script other than <typed id>, the id given.`, with the hint `Deploy without that id: the storage zone a project names serves one script.` The sentence is the same whether the zone is marked for the project's script or for a third one: it does not say whose assets the zone holds, and the script the marker names is not printed. It reads the same for an id typed as `[id]` and as `--id`. The hint does not offer another `binding`: changing it would move the project's own script to another zone on its next deploy. With `binding` left out, the zone's name is made from the typed script's name, so another storage zone is used or created, and the listed pull zones are made to serve from it and to run the typed script. The question's lines name both scripts. A deploy with a typed id can write that script's new pull zone into a file that names another script: when it creates a pull zone (no zone is listed, or an entry has a name and no id), the zone's id is written to `scripts.pullZones` of the project's `bunny.jsonc`, whose `scripts.id` is still the project's own script.

**When `deploy --force` creates the script in the same run**, the pull zone created with the script is the one set up, when the file lists none: its origin is replaced by the storage zone and the script is reached through the two rules. No second pull zone is created. When the file lists pull zones, those are set up and the script's own pull zone is left alone. When the creation answered no pull zone and the file lists none, the code is published and the assets are not deployed, with exit code 0 and the warning `The new script has no pull zone, so its assets were not deployed. Add a pull zone to scripts.pullZones in <path> and deploy again.`

**`BUNNYNET_STORAGE_URL`** sends every storage request of a deploy to one address in place of the storage hosts, for a run against a fake. It must be `http://127.0.0.1:<port>` or `http://[::1]:<port>`, with nothing after the port; anything else is refused before the login. Whenever it is in effect, one line on stderr says so, in text mode and under `--output json`: `ℹ Storage requests go to http://127.0.0.1:<port> (BUNNYNET_STORAGE_URL).` **A `.env` file in the working directory that sets it has the same effect**, since the CLI loads `.env`: the files of the deploy and the storage zone's password then go to a port of your machine and not to bunny.net. That line is the signal; a deploy to production never prints it. The variable is not passed to the processes the CLI starts. When the API address is not the default (`BUNNYNET_API_URL`, or a profile's `api_url`) and the variable is not set, a deploy with assets is refused: `Assets cannot be deployed while the API address is not the default (set by BUNNYNET_API_URL).`

**Limits.**

- **A deploy with assets is not atomic.** The files are uploaded, then the old ones removed, then the code published, one after another: for a moment visitors can get new files with the old code, and a deploy that fails midway leaves that state until the next one succeeds.
- Press Ctrl-C once and wait while a pull zone is created: the creation and the write of its id are finished together.
- The file is not checked for trust, and it decides what is published, which storage zone is emptied and which pull zones are re-pointed: see "Whose file it is, is not checked" in [the `scripts` section](#the-scripts-section-of-bunnyjsonc).
- Nothing of the pull zones is undone when `assets` is taken out of the file: the zones keep the storage zone as their origin and keep the two rules.

> **Note:** `bunny scripts deploy` works regardless of how the script was created or whether GitHub Actions is configured. The last deployment always wins — whether triggered by a GitHub Action or a manual CLI deploy.

#### `bunny scripts link`

Link the current directory to an Edge Script: its id is written as `scripts.id` into the `bunny.jsonc` of the working directory, which every `bunny scripts` command run there then reads. No `.bunny/script.json` is written.

One `bunny.jsonc` names one script, as one configuration file does in Wrangler: in a monorepo each package that deploys a script has its own `bunny.jsonc`, and a command uses the nearest one, here or above. So `link` writes the file of the directory it runs in, never one above. With `--config <path>` it writes that file, of any name, and makes it when it is missing and its directory exists. It reads and removes no `.bunny/script.json` then. The picker's offer (see [`bunny scripts stats`](#bunny-scripts-stats)) follows the nearest file instead: below a `bunny.jsonc` whose section names no script, it writes `scripts.id` into that file, so the subdirectory belongs to that project.

```bash
# Interactive — select from list
bunny scripts link

# Non-interactive
bunny scripts link --id <script-id>
```

What it prints:

```bash
bunny scripts link --id 12345
# ✓ Linked to my-script (12345).
# ✓ Wrote bunny.jsonc (script 12345). Commit it.
```

- **No `bunny.jsonc` here: one is made**, with `$schema`, `version` and `"scripts": { "id", "name", "type" }`, and the default mode.
  - When a `bunny.jsonc` above was the nearest, a warning names it, also when it cannot be read or does not parse: `⚠ ../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.`
  - That file is not changed, and nothing of it is copied: its `main`, `assets` and `pullZones` no longer apply here, also when it names the same script.
  - From this directory on, `bunny scripts`, `bunny apps` and `bunny sites` read the new file.
- **A `bunny.jsonc` with no `scripts` section gains one**, as its last key; nothing else moves. It must have a `version` this CLI knows. A blank `bunny.jsonc` is refused.
- **A section that names no script gains `id`**, and `name` and `type` when it has none.
  - A `name` or `type` it has is kept. When it is not the script's, a warning says so: `⚠ bunny.jsonc keeps "name": "site"; script 12345 is named "my-script".`
  - A name `bunny.jsonc` cannot hold is left out, with a warning.
- **A DNS script is refused**, after it is read: `✖ Script 12345 is a DNS script, which bunny.jsonc does not record.`, with the hint ``Give its id to each `bunny scripts` command you run; `bunny dns scripts link 12345` links it for `bunny dns scripts` only.``, exit 1. Nothing is written or removed. The picker lists no DNS script. No `bunny scripts` command records a DNS script any more: give its id to each command, which then shows and reads it as before. A `.bunny/script.json` that an earlier version wrote for a DNS script is still merged into a section with no `scripts.id`, as any link is: the merge does not know a script's kind.
- **A section that names a script.** With `--id` of that script, nothing is written: `✓ bunny.jsonc already names script 12345; nothing was written.` With another `--id`, or with no `--id`, `link` refuses before the picker: `✖ bunny.jsonc names script 67890 already (scripts.id).` The hint is `To link script 12345 instead, change scripts.id in bunny.jsonc by hand.`, or, with no id, `Change scripts.id in bunny.jsonc by hand to link another script.`
- **A `.bunny/script.json` in the working directory**, whatever it names, is removed once `bunny.jsonc` is written, and the line says so: `✓ Wrote bunny.jsonc (script 12345) and removed .bunny/script.json. Commit bunny.jsonc.`
  - One that cannot be removed gets `⚠ Could not remove .bunny/script.json (<why>). It is no longer read: remove it.`, exit 0. `<why>` is as under "A link beside the file".
  - A link file in a directory above is never touched, and nothing under a `.bunny` that is a symbolic link is read or removed.
- **A `bunny.jsonc` that is a symbolic link is written through**, as `create` writes it, out of the project included: the file it points at is the one written. One that points at nothing is refused as a file that cannot be read (`Could not read bunny.jsonc (ENOENT).`), and nothing is made where it leads.
- `.bunny/script.json` belonged to one checkout; `bunny.jsonc` is shared by everyone who uses the repository, CI included. Check the id before you commit the file.

**Where `link` refuses.** `bunny.jsonc` and `.bunny/script.json` in the working directory are checked first, before the login is checked and before anything is sent, with or without `--id`. A refusal changes no file and exits 1.

| The working directory                                                        | Error                                                                                                          | Hint                                                                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `bunny.jsonc` names a script, and `--id` names another                       | `bunny.jsonc names script <found> already (scripts.id).`                                                       | `To link script <id> instead, change scripts.id in bunny.jsonc by hand.`                   |
| `bunny.jsonc` names a script, and no `--id` is given                         | the same                                                                                                       | `Change scripts.id in bunny.jsonc by hand to link another script.`                         |
| `bunny.jsonc` has no section, and no `version` or one this CLI does not know | `bunny.jsonc has no version this CLI can add a scripts section under (<none, the version, or not text>).`      | `Set "version": "2026-05-11" in it.`; for a date this CLI does not know, `Update the CLI.` |
| `bunny.jsonc` may not be read (`EACCES`, `EPERM`)                            | `Could not read bunny.jsonc (<code>).`                                                                         | `Make bunny.jsonc readable.`                                                               |
| `bunny.jsonc` is a directory                                                 | `Could not read bunny.jsonc (EISDIR).`                                                                         | `Remove bunny.jsonc.`                                                                      |
| `bunny.jsonc` cannot be read for another reason (a link that leads nowhere)  | `Could not read bunny.jsonc (<code>).`                                                                         | `Fix it.`                                                                                  |
| `bunny.jsonc` is empty, or holds only white space and comments               | `bunny.jsonc holds no configuration.`                                                                          | `Remove it.`                                                                               |
| `bunny.jsonc` does not parse, or its section is invalid                      | `bunny.jsonc cannot be used (<n> issues).` or `bunny.jsonc is not a valid scripts configuration (<n> issues).` | the issues, one per line, then `Fix it.`                                                   |
| `bunny.jsonc` is read-only                                                   | `bunny.jsonc cannot take scripts.id (the file is read-only).`, or with the system's code                       | `Make the file writable.`                                                                  |
| a comment is where `scripts.id` would go                                     | `bunny.jsonc cannot take scripts.id (a comment is where it would go).`                                         | `Move the comment.`                                                                        |
| No `bunny.jsonc`, and no file can be made in this directory                  | `bunny.jsonc cannot be created in this directory (<code>).`                                                    | `Make the directory writable.` for `EACCES`, `EPERM` and `EROFS`; none otherwise           |

**When the write fails.** Another command can change the file while the script is fetched or picked, or the system can refuse the write. Then a warning says why, and what to do where something can be done, followed by `✖ Script 12345 was not linked: it could not be recorded in bunny.jsonc.` with the hint `Read the warning printed before this error (on stderr): it says why.`, exit 1:

| What happened                                                 | The warning                                                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another command wrote a different `scripts.id` meanwhile      | `bunny.jsonc names script <found> now (scripts.id), and was left as it is. To link script <id> instead, change scripts.id in bunny.jsonc by hand.` |
| `bunny.jsonc` was edited meanwhile                            | ``bunny.jsonc changed during the link, and was left as it is. Run `bunny scripts link --id <id>` again.``                                          |
| A `bunny.jsonc` appeared meanwhile                            | ``A bunny.jsonc appeared in this directory during the link, and was left as it is. Run `bunny scripts link --id <id>` again.``                     |
| `bunny.jsonc` is gone                                         | ``bunny.jsonc is no longer there; nothing was written. Run `bunny scripts link --id <id>` again.``                                                 |
| The directory is gone                                         | `This directory is no longer there; nothing was written.`                                                                                          |
| The system refused the write to `bunny.jsonc`                 | ``Could not write bunny.jsonc (<code>). Check the file, then run `bunny scripts link --id <id>` again.``                                           |
| The system refused the write of a new `bunny.jsonc`           | ``bunny.jsonc may be there, incomplete (<code>). Remove it, then run `bunny scripts link --id <id>` again.``                                       |
| bunny.net answered with another script than the one asked for | `bunny.net answered with script <answered> when asked for script <id>; bunny.jsonc was left as it is.`                                             |

Under `--output json` nothing is asked: `--id` is required, and the command prints `{ "Id": …, "Name": … }`. The `Wrote` line and the warnings are on stderr.

Ctrl-C while `bunny.jsonc` is written waits for the write and the removal to finish, and their lines are printed.

#### `bunny scripts list`

List all Edge Scripts.

```bash
bunny scripts list
bunny scripts ls
bunny scripts list --output json
```

`--output json` prints an array of scripts sorted by name. Keys are PascalCase, dates are UTC instants, and a value the script does not have is `null`. The deployment key is not printed.

```json
[
  {
    "Id": 12345,
    "Name": "my-script",
    "Type": "standalone",
    "LastModified": "2026-03-04T05:06:07.891Z",
    "DefaultHostname": "https://my-script.b-cdn.net",
    "SystemHostname": "https://my-script.bunny.run",
    "CurrentReleaseId": 678,
    "PullZones": [{ "Id": 42, "Name": "my-zone", "Hostname": "https://my-zone.b-cdn.net" }],
    "Integration": null,
    "MonthlyRequests": 67890,
    "MonthlyCpuTimeMs": 4321,
    "MonthlyCost": 12.34
  }
]
```

`Type` is `standalone` or `middleware`. `DefaultHostname`, `SystemHostname` and a pull zone's `Hostname` are printed exactly as the API reports them for a script. The API has been seen to report them with their scheme (`https://`), so check for one before adding it. `Integration` is `null`, or `Id`, `RepositoryId`, `Repository` (`Id`, `Name`, `Private`, `TemplateUrl`) and `Deploy` (`Branch`, `InstallCommand`, `BuildCommand`, `EntryFile`, `CreateWorkflow`).

#### `bunny scripts show`

Show details for an Edge Script. With no ID, the script is `scripts.id` of `bunny.jsonc`, else the linked script from `.bunny/script.json`: see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc). Output includes the script's hostnames (system and custom) with their SSL status.

```bash
bunny scripts show <script-id>
bunny scripts show
```

`--output json` prints the script as `list` does (its `Type` can also be `dns`), plus two arrays:

- `Variables`: each `Id`, `Name`, `DefaultValue` (`null` when the variable has none) and `Required`.
- `Hostnames`: each `Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType` (`unknown`, `http01`, `dns01`, `custom`, `managed`) and `CertificateKeyType` (`ecdsa`, `rsa`).

If the hostnames of a linked pull zone cannot be read, the command still succeeds and leaves them out. It prints a warning on stderr in every format: under `--output json` the warning is on stderr and the document, with the hostnames it could read, on stdout.

#### `bunny scripts stats`

Show usage statistics for an Edge Script — request, CPU, and cost totals over the period, plus a per-bucket requests-served bar chart in text mode (buckets are labelled with friendly UTC dates, e.g. `May 19, 2026`, or date + time with `--hourly`). Defaults to the last 30 days.

When no ID is given, the command uses `scripts.id` of `bunny.jsonc`, else the linked script from `.bunny/script.json`: see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc). If nothing names a script, it prompts you to pick one and offers to remember it for next time, as `scripts.id` in `bunny.jsonc`.

- When the nearest `bunny.jsonc` has a section, here or above, the offer writes into that section (`Write scripts.id <id> to <path>?`).
- Otherwise it writes the working directory's file, made or given a section as [`bunny scripts link`](#bunny-scripts-link) does (`Create bunny.jsonc with scripts.id <id> ("<name>")?`, or `Write scripts.id <id> ("<name>") to bunny.jsonc?`).
- The offer is not made where `link` would refuse; a warning says why.
- Nor is it made in a directory with no `bunny.jsonc` below one that has no `scripts` section (one holding `app` or `sites`): a file made here would hide that one, for `bunny apps` and `bunny sites` too, so a line says so, and `--link`, or `bunny scripts link`, makes it anyway.
- In `--output json` mode the picker is skipped and the command errors instead. In CI, pass an ID or commit a `bunny.jsonc` with `scripts.id`.

```bash
bunny scripts stats
bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
bunny scripts stats 12345 --hourly
bunny scripts stats 12345 --output json

# Pick interactively without being asked to remember the script (e.g. one-off checks)
bunny scripts stats --no-link
```

| Flag             | Description                                                                           |
| ---------------- | ------------------------------------------------------------------------------------- |
| `--from`         | Start: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to 30 days ago            |
| `--to`           | End: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to today                    |
| `--hourly`       | Group statistics by hour instead of by day                                            |
| `--link`         | Remember the picked script as `scripts.id` in `bunny.jsonc` (`--no-link`: do not ask) |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                      |

`--from` and `--to` are read as UTC. A date alone (`2026-05-01`) is midnight UTC at the start of that day. A date and time (`2026-05-01T10:00`, with optional seconds) is UTC unless it carries a zone (`Z` or `+02:00`). Anything else, such as `2026/05/01` or `May 1 2026`, is refused before any request, and so is a date that does not exist.

`--output json` prints the window that was asked for, the totals, and one bucket per step of time:

```json
{
  "From": "2026-05-01T00:00:00.000Z",
  "To": null,
  "Hourly": false,
  "TotalRequests": 1234567,
  "TotalCpuTimeMs": 7654,
  "AverageCpuTimeMs": 1.23,
  "TotalMonthlyCost": 9.87,
  "Buckets": [
    {
      "Time": "2026-05-01T00:00:00Z",
      "Requests": 100,
      "AverageCpuTimeMs": 1.5,
      "TotalCpuTimeMs": 150
    }
  ]
}
```

`From` and `To` are `null` when the flag was not given. In a bucket, a value the API did not report for that step is `null`.

#### `bunny scripts delete`

Delete an Edge Script. With no ID, the script is `scripts.id` of `bunny.jsonc`, else the linked script: see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc). Requires double confirmation (or `--force` to skip). Under `--output json`, and wherever there is no terminal to answer, `--force` is required.

```bash
bunny scripts delete <script-id>
bunny scripts delete
bunny scripts delete <script-id> --force
```

| Flag             | Description                                                      |
| ---------------- | ---------------------------------------------------------------- |
| `--force`        | Skip confirmation prompts                                        |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc` |

In a project whose `bunny.jsonc` has a `scripts` section, `delete` also takes the deleted script out of the project's files, whether the id was typed or came from the project:

- When `scripts.id` is the deleted script, it is removed from the file: `✓ Removed scripts.id from bunny.jsonc.` The section stays, also when the id was its only key, so the next command there says `bunny.jsonc names no script.` or asks you to pick one. Only the id is removed: after `bunny scripts create` and then `delete`, the section keeps `name`, `type` and `pullZones`. That is a script for `deploy --force` or `create` to make under that name, with the deleted script's pull zone still listed: remove the entry if the zone is gone.
- When `.bunny/script.json` in the directory of that `bunny.jsonc` names the deleted script, the link file is removed: `✓ Removed .bunny/script.json.` Left there, it would be merged into the file by the next command, as the id of a script that is gone. A link that names another script is left.
- `delete` never merges a link. When the section has no `id` and the link beside the file names a script, that script is the one deleted, the id is not written into `bunny.jsonc`, and the link is removed after. Not under `--config`: there the link is not read to choose the script, and `delete` fails with `<path> names no script.` The link beside the named file is still removed after a deletion when it names the deleted script.

When a file cannot be updated, the script is deleted all the same and the exit code is 0. A warning says what is left to do:

- `⚠ <path> still names the deleted script. Remove scripts.id from it.` The id could not be taken out of the text alone: a comment is beside it, or the number is written in a form the edit does not take (`1e3`).
- `⚠ <path> could not be rewritten (<code>); it may still name the deleted script. Check it.` A write the system cuts short can leave the file damaged.
- `⚠ <link> still names the deleted script and could not be removed (<why>). Remove it.`
- `⚠ <link> was not read (<why>); if it names the deleted script, remove it.`

`<code>` and `<why>` are as in the `scripts` section's entry. Fix these by hand: a `scripts.id` or a link that names a deleted script sends the next command to a script that does not exist.

Outside such a project `delete` changes no file: a link that names the deleted script stays.

`delete` removes nothing of a script's assets. The storage zone, its files and its marker (`.bunny/assets.json`) stay on the account, and `scripts.pullZones` is left in the file as it is. After a `delete`, a `deploy --force` that creates a new script from the same file sets up the pull zones the list still names, and fails on the first that is gone (`Pull zone <id> (scripts.pullZones[<n>] in <path>) was not found.`). A script created again under the same name gets the same storage zone name, and the old marker refuses its sync: delete `.bunny/assets.json` from the zone, or set `scripts.assets.binding` to another name.

`--output json` prints `{ "Id": 12345, "Deleted": true }`. When `bunny.jsonc` named the deleted script, the document gains two keys:

```json
{
  "Id": 12345,
  "Deleted": true,
  "ConfigFile": "bunny.jsonc",
  "IdRemoved": true
}
```

`ConfigFile` is the path of the file, as read from the working directory. `IdRemoved` is `false` when the id is still in the file, and `IdNotRemoved` then says why: `"held"` (the id cannot be taken out of the text alone, because a comment is beside it or the number is written in a form the edit does not take, such as `1e3`: remove `scripts.id` by hand) or `"write-failed"` (the system refused the write, with its code in `IdNotRemovedCode`; a write cut short can leave the file damaged, so check it). Both keys are left out, not `null`, when the file did not name the script, so the document of a project without a `scripts` section is unchanged. In the same way `LinkFile` (the link's path) and `LinkRemoved` are there when the link beside the file named the deleted script, or could not be read to find out. `LinkRemoved` is `false` when that file is still there, and `LinkNotRemoved` says which case it is: `"not-removed"` (it names the deleted script: remove it) or `"not-read"` (it could not be read, so whether it names the script is not known: look at it). `LinkNotRemovedReason` is the system's code, or which check the file failed: `link`, `directory-link`, `not-file`, `too-long`. Under `--output json` the lines above are not printed: the document is where a program reads what was done, and a `false` in it means the file is still to be fixed by hand. Documents have PascalCase keys; an error document keeps its lower-case keys (`error`, `hint`, `status`).

Ctrl-C while the deletion request is running stops the command, as it did before: the request may or may not have reached the API. Once the API has answered that the script is deleted, the project's files are still updated: a Ctrl-C then does not stop that. The command then ends without printing what it did: check `bunny.jsonc` and `bunny scripts list`.

#### `bunny scripts deployments`

Manage Edge Script deployments.

##### `bunny scripts deployments list`

List deployments for an Edge Script. With no ID, the script is `scripts.id` of `bunny.jsonc`, else the linked script: see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc).

```bash
bunny scripts deployments list
bunny scripts deployments ls
bunny scripts deployments list <script-id>
bunny scripts deployments list --limit 10
bunny scripts deployments list --output json
```

| Flag             | Description                                                                           |
| ---------------- | ------------------------------------------------------------------------------------- |
| `--limit`        | Show at most this many deployments, newest first                                      |
| `--link`         | Remember the picked script as `scripts.id` in `bunny.jsonc` (`--no-link`: do not ask) |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                      |

Without `--limit` the command shows the start of the history, as much as the API returns in one request. With it, it shows at most that many, newest first; deleted ones are not counted. A bare `--limit`, or one given more than once, is an error. Dates are shown in your local time.

In text mode, when the script is serving a release, the addresses it is live at are printed after the table. If the hostnames of a linked pull zone cannot be read, a warning on stderr says so and the command still succeeds.

`--output json` prints an array, newest first. The release's code is not printed.

```json
[
  {
    "Id": 678,
    "Uuid": "0b6c…",
    "Status": "live",
    "Author": "Ada",
    "AuthorEmail": "ada@example.com",
    "Note": "fix headers",
    "CommitSha": "9fceb02",
    "ReleasedAt": "2026-03-03T23:30:00.000Z",
    "PublishedAt": "2026-03-03T23:45:10.500Z"
  }
]
```

`Status` is `live` or `archived`. `PublishedAt` is `null` for a release that was never published.

##### `bunny scripts deployments publish`

Publish (roll back to) a past deployment by its release ID, as shown in `deployments list`. `bunny scripts deploy` already uploads and publishes in one step; use this to re-publish an earlier release without touching the current code. It does not sync static assets: the files in the storage zone stay those of the last `deploy`. With no script ID, the script is `scripts.id` of `bunny.jsonc`, else the linked script: see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc). Asks for confirmation unless `--force`; under `--output json`, and wherever there is no terminal to answer, `--force` is required.

```bash
bunny scripts deployments publish <release-id>
bunny scripts deployments publish <release-id> <script-id>
bunny scripts deployments publish <release-id> --force
```

| Flag             | Description                                                      |
| ---------------- | ---------------------------------------------------------------- |
| `--force`        | Skip the confirmation prompt                                     |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc` |

#### `bunny scripts env`

Manage environment variables and secrets for an Edge Script. All subcommands default to `scripts.id` of `bunny.jsonc`, else the linked script (see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc)); pass `--id <script-id>` to target another.

##### `bunny scripts env list`

List environment variables and secrets.

```bash
bunny scripts env list
bunny scripts env ls
bunny scripts env list --output json
```

##### `bunny scripts env set`

Set an environment variable or secret. Runs interactively when arguments are omitted. The variable name is uppercased. Whenever the value is prompted for, the command also asks whether it is a secret, defaulting to yes for names that look like credentials. A value given on the command line is stored as a plain variable unless `--secret` is passed, whatever the name looks like. Under `--output json` nothing is asked: the name and the value are required. `--from-file` opens the pickers of `env push` and so needs a terminal; in a pipeline, or under `--output json`, use `bunny scripts env push <file> --all`.

```bash
bunny scripts env set MY_VAR value
bunny scripts env set            # interactive
bunny scripts env set API_KEY   # prompts for the value, and whether it is a secret
bunny scripts env set API_KEY secret-value --secret
bunny scripts env set --from-file .env   # same as `scripts env push .env`
```

| Flag             | Description                                                                     |
| ---------------- | ------------------------------------------------------------------------------- |
| `--secret`       | Store as an encrypted secret                                                    |
| `--from-file`    | Push a `.env` file to the script, as `env push` does                            |
| `--id`           | Edge Script ID (default: `scripts.id` of `bunny.jsonc`, else the linked script) |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                |

##### `bunny scripts env remove`

Remove an environment variable or secret. Shows an interactive picker when no name is given; prompts for confirmation unless `--force`. Under `--output json` nothing is asked: the name and `--force` are required. Wherever there is no terminal to answer, `--force` is required too. On a script with nothing to remove it prints `{ "Removed": false }` under `--output json`.

```bash
bunny scripts env remove MY_VAR
bunny scripts env rm MY_VAR -f
```

##### `bunny scripts env pull`

Pull environment variables to `.bunny/.env`, readable by you only. Secrets are not included: their values cannot be read back. Under `--output json` the variables are printed and no file is written.

```bash
bunny scripts env pull
bunny scripts env pull <script-id>
bunny scripts env pull --force
```

| Flag             | Description                                                      |
| ---------------- | ---------------------------------------------------------------- |
| `--force`        | Overwrite an existing `.env` without prompting                   |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc` |

##### `bunny scripts env push`

Push a local `.env` file to an Edge Script. Reads the nearest `.env` unless a path is given, then asks which variables to push and which of them are secrets. Without a terminal, `--all` is required rather than assumed, so a pipeline never uploads a whole `.env` by accident. The secret choice is pre-selected from the variable name (`TOKEN`, `SECRET`, `PASSWORD`, `_KEY`, and friends), so a credential is not stored as a readable variable by accident. `--secrets` and `--plain` override that guess, and a name they don't match in the file is an error rather than a silent fall back to the guess.

Cancelling either picker (Ctrl-C or Esc) pushes nothing and exits non-zero; confirming an empty selection prints `Nothing pushed.` and exits 0.

A quoted value may span lines, so a PEM key or a service-account blob pushes whole; an unclosed quote is an error, since the alternative is pushing a truncated credential under a success message. Inline `#` comments are stripped from unquoted values.

Names already held by the opposite type are skipped rather than failing the push: the API cannot convert a variable into a secret, so remove it first. A write the API rejects is reported per variable and exits non-zero, so a half-pushed env can't pass unnoticed.

```bash
bunny scripts env push                                # pick from the nearest .env
bunny scripts env push .env.production --all          # push a whole file, no prompts
bunny scripts env push --all --secrets DB_TOKEN,API_KEY
bunny scripts env push --all --plain PUBLIC_URL
```

| Flag             | Description                                                                     |
| ---------------- | ------------------------------------------------------------------------------- |
| `--all`          | Push every variable in the file without prompting                               |
| `--secrets`      | Names to store as encrypted secrets, overriding the name guess                  |
| `--plain`        | Names to store as plain variables, overriding the name guess                    |
| `--id`           | Edge Script ID (default: `scripts.id` of `bunny.jsonc`, else the linked script) |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                |

#### `bunny scripts domains`

Manage custom domains for an Edge Script. A script's domains live on its linked pull zone, so these commands operate on that pull zone. All subcommands default to `scripts.id` of `bunny.jsonc`, else the linked script (see [the `scripts` section of `bunny.jsonc`](#the-scripts-section-of-bunnyjsonc)); pass a trailing `[id]` positional (or the equivalent `--id <script-id>` flag) to target another, and `--pull-zone <id>` when a script has more than one linked pull zone. (`bunny scripts hostnames` is kept as a hidden alias.)

##### `bunny scripts domains add`

Add a custom domain. SSL is **not** requested by default — a free certificate can only be issued once your DNS points at bunny.net, so the command prints the `CNAME` record to create. When run interactively it then offers to wait while DNS propagates (checking every few seconds, up to 10 minutes) and issues the certificate automatically once the domain is live; pass `--wait` to do that without the prompt, or `--ssl` to issue a certificate immediately. HTTP is redirected to HTTPS by default (opt out with `--no-force-ssl`).

If the domain is already in one of your Bunny DNS zones, it offers to add (or repoint) the DNS record for you instead, then issues the certificate straight away. If the domain's nameservers already point at bunny.net but no zone exists in your account (a deleted zone, or nameservers set at the registrar first), it offers to create the zone before adding the record. Every write is confirmed first.

```bash
# Add a domain, get DNS instructions, and optionally wait for DNS + HTTPS
bunny scripts domains add shop.example.com

# Add, wait for DNS to propagate, then enable HTTPS — no prompts
bunny scripts domains add shop.example.com --wait

# Add and request SSL now (DNS must already be pointed at bunny.net) — HTTPS forced
bunny scripts domains add shop.example.com --ssl

# Add and request SSL without forcing HTTPS
bunny scripts domains add shop.example.com --ssl --no-force-ssl

# Target a script other than the project's
bunny scripts domains add shop.example.com 12345
```

| Flag             | Description                                                                     |
| ---------------- | ------------------------------------------------------------------------------- |
| `--ssl`          | Issue a free SSL certificate now and force HTTPS (requires DNS pointed)         |
| `--wait`         | Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL           |
| `--no-force-ssl` | When issuing SSL, keep serving HTTP instead of redirecting to HTTPS             |
| `[id]` / `--id`  | Edge Script ID (default: `scripts.id` of `bunny.jsonc`, else the linked script) |
| `--pull-zone`    | Pull zone ID (required if the script has multiple linked zones)                 |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc`                |

`--output json` prints `Hostname`, `PullZoneId`, `CnameTarget`, `Ssl`, `ForceSSL` and `SslError`, and asks nothing. The exit code is 1 when a certificate was asked for and was not issued (`--ssl`, or `--wait` when the pull zone has a hostname to point the domain at); the domain is on the pull zone all the same, and `SslError` says why. The wait gives up after 10 minutes, and stops at once on a failure that waiting cannot fix, such as a rejected API key or a hostname that is no longer on the pull zone.

##### `bunny scripts domains ssl`

Request a free SSL certificate for a custom domain. Run this after the domain's DNS points at bunny.net (see the `CNAME` printed by `domains add`). HTTP is redirected to HTTPS by default; pass `--no-force-ssl` to keep plain HTTP.

```bash
bunny scripts domains ssl shop.example.com
bunny scripts domains ssl shop.example.com --no-force-ssl
```

##### `bunny scripts domains list`

List the domains on a script's pull zone, with SSL and Force SSL status.

```bash
bunny scripts domains list
bunny scripts domains ls
bunny scripts domains list --output json
```

`--output json` prints an array with one entry per hostname, the zone's system hostname first and then by name. Each entry has the keys of a hostname in `bunny scripts show`: `Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType` and `CertificateKeyType`.

##### `bunny scripts domains remove`

Remove a custom domain. System hostnames controlled by bunny.net cannot be removed.

```bash
bunny scripts domains remove shop.example.com
bunny scripts domains remove shop.example.com --force
```

#### `bunny scripts docs`

Open the Edge Scripts documentation in your browser. No login is needed. With `--output json` the browser is opened all the same, and the document is `{ "Url": "https://bunny.net/docs/scripting" }`.

```bash
bunny scripts docs
```

### `bunny sites`

> **Preview**: `bunny sites` is in public preview; commands and flags may still change.

Host static sites on bunny.net. Each site is two resources provisioned and wired together for you: a **storage zone** holding the files and a **pull zone** serving them over the CDN, with edge rules that route requests to the deploy that should answer them. Zones are named `sites-<name>-<suffix>` (the prefix groups them in the dashboard; the suffix is because zone names are global across bunny.net) while commands take the clean site name.

Deploys are immutable: every `sites deploy` uploads to its own `deploys/<id>/` directory and then goes live. Publishing retargets the pull zone's rewrite rule and purges the cache, so going live and rolling back to any earlier deploy are instant and move no files. HTML is served with `max-age=0` so browsers pick up new deploys immediately, while static assets get a one-day browser cache. Deploy IDs are the git short SHA when the working tree is clean and a content hash otherwise, which makes redeploying identical content a no-op. Each deploy is its own folder in your storage zone and is billed until deleted, so `sites deploy` prunes after publishing, keeping only the live and previous deploys (rollback to the previous one stays instant). Set `sites.keep` in `bunny.jsonc` to keep the newest N instead, or `"all"` to never prune. Sites created before auto-prune keep every deploy until someone opts in: the next `sites deploy` in a terminal asks once and records the answer on the site, so CI follows it too; non-interactive deploys never prune an un-opted-in site and print how to choose. Every deploy ends by saying how many deploys are stored and their total size, and warns when nothing is being pruned. `sites deployments prune` uses the same setting unless you pass `--keep`.

Commands take the site as an optional positional (`[site]`), except `deploy`, `ci init`, `deployments publish`, and `deployments delete`, which use `--site`. Either accepts the site name or its storage zone ID. When omitted, the site resolves from the directory's linked site (`.bunny/site.json`, written by `sites link` or by `create`/`deploy`), then `sites.name` in `bunny.jsonc`, then an interactive picker that offers to link. Non-interactive runs (`--output json`, no TTY, or `--force` on a destructive command) error instead of prompting.

```bash
# Provision a site
bunny sites create                                    # interactive: prompts for a name (directory-name suggestion)
bunny sites create my-site                            # served at sites-my-site-<suffix>.b-cdn.net
bunny sites create my-site --region NY                # store the files in New York (default: DE)
bunny sites create my-site --tier ssd                 # Edge (SSD) storage tier; DE only, fixed at creation
bunny sites create my-site --domain example.com       # also attach a custom production domain
bunny sites create my-site --from-zone my-zone        # import an existing storage zone + pull zone, keeping its hostnames

# Deploy
bunny sites deploy                                    # detects the framework, offers to build, then deploys
bunny sites deploy ./dist                             # deploy a directory and publish it as the live site
bunny sites deploy --build                            # run `sites.build` from bunny.jsonc (else the detected build), then deploy
bunny sites deploy --build "npm run build" --env API_URL=https://api.example.com
bunny sites deploy ./dist --site my-site --force      # target a site explicitly; redeploy unchanged content
bunny sites deploy ./catalog --deploy-id 20260827-1433-r42   # your own release ID instead of the git sha / content hash
bunny sites deploy ./dist --keep 3                    # this run only: keep the newest 3 deploys (live and previous always kept)

# Deploys: list, publish (roll back), prune, delete
bunny sites deployments list                          # ● Live / ○ Previous markers, created, source, files, size
bunny sites deployments publish a1b2c3d4              # promote a past deploy (alias: promote)
bunny sites deployments publish --previous            # instant rollback
bunny sites deployments prune --keep 10               # delete old deploys (default: sites.keep or the site's setting; never live/previous)
bunny sites deployments delete a1b2c3d4 --force       # delete one deploy (never the live or rollback deploy)

# Custom production domains
bunny sites domains list
bunny sites domains add shop.example.com              # prints the DNS record to create (or offers to set it in Bunny DNS)
bunny sites domains add shop.example.com --wait       # add, wait for DNS, then issue SSL and force HTTPS
bunny sites domains add shop.example.com --ssl --no-force-ssl   # issue SSL now, keep HTTP available
bunny sites domains ssl shop.example.com
bunny sites domains remove shop.example.com --force

# Inspect, open, and force HTTPS on the b-cdn.net system host
bunny sites list                                      # alias: ls
bunny sites show                                      # resources, domains, SSL state, current deploy
bunny sites open --print
bunny sites ssl --no-force-ssl

# CI, linking, maintenance
bunny sites ci init                                   # GitHub Actions: push to main goes live
bunny sites ci init --framework astro
bunny sites link my-site
bunny sites unlink
bunny sites delete my-site --keep-storage             # typed-name confirmation; keeps the deploy files
```

**Client-side routing and 404s.** Single-page apps serve `index.html` for extensionless paths that aren't files (a refresh on `/products/42` returns the app with a 200), while missing assets still 404. This is on automatically when the detected framework is a single-page one (Vite, Create React App, React Router, Angular, Vue CLI, Ember, Preact, Blazor WebAssembly) and the output has a root `index.html` and no `404.html` (a built not-found page wins over the framework heuristic); set `sites.spa` to `true` or `false` in `bunny.jsonc`, or pass `--spa`/`--no-spa` on the deploy, to decide yourself. When neither applies but the output looks client-routed (a single root `index.html` plus scripts), an interactive deploy asks once and saves the answer to `sites.spa`; the flags answer it in scripts. Otherwise a root `404.html` in the output (as Astro, Eleventy, Hugo, and most static generators emit) becomes the site's not-found page, served with a 404 status. The choice is recorded per deploy and follows rollbacks; `sites show` prints the live one.

Preconfigure the `sites` block in `bunny.jsonc` (`name`, `build`, `dir`, `spa`, `keep`) and a deploy needs no arguments: `bunny sites deploy --build`. `sites ci init` reads the same block, so the generated workflow builds and deploys exactly what the local command does; without it, the framework is detected from `package.json` deps, a Blazor WebAssembly `.csproj`, `Gemfile`, or a `hugo`/`python`/`zola` config file, with the lockfile picking the package manager. `sites create` offers to scaffold the workflow on GitHub repos.

**Importing an existing zone.** `sites create <name> --from-zone <zone>` turns a storage zone you already serve through a pull zone (for example one deployed by a community storage action) into a site, so custom hostnames, certificates, and DNS stay as they are. The import only writes the site state and the edge rules that block `/_bunny/` and `/deploys/`; nothing else visitors see changes until the first `sites deploy`, which adds the rest of the site's rules and cache settings and goes live on the existing hostnames (a wildcard hostname never becomes the production domain). Files already at the zone root stay in storage but stop being served after that deploy; delete them yourself once you're happy. The edge blocks `_bunny/` and `deploys/` at any depth, so a nested path such as `docs/_bunny/` or `assets/deploys/` stops being served at import. The import refuses a zone that already has a root `deploys` or `_bunny` entry, a pull zone running an edge script, or anything but exactly one storage-backed pull zone; `--region`, `--tier` and `--domain` don't apply. Other edge rules on the pull zone are left in place. `sites delete` treats an imported site like any other and deletes both zones with everything in them.

Every deploy publishes: the files land in an immutable `deploys/<id>/` directory and the rewrite rule is pointed at it, so `deployments publish` rolls back to any earlier deploy by moving that pointer, with no files moving and nothing re-uploaded. The ID is the git short-sha when the tree is clean, a content hash otherwise, or whatever `--deploy-id` supplies (letters, digits, `-`, `_`, `.`; 4-64 chars; case-sensitive): a custom ID never aliases onto another deploy's content, and reusing one for different content asks before replacing (`--force` skips the prompt); a replacement clears the old files first, so nothing stale survives. The live deploy and the rollback target are never replaced in place; deploy those under a new ID. Content is root-served, so absolute asset paths work as-is. Direct `/deploys/<id>/` URLs are blocked at the edge. Site state lives at `_bunny/site.json` inside the storage zone (also blocked at the edge); `.bunny/site.json` is only a local pointer, so a fresh clone can `sites link` and pick up where the last machine left off.

**Routing a path to another origin.** An Override Origin URL edge rule never takes priority over the site's storage origin, whatever the rule order. To send a path such as `/api/*` to another backend, add its pattern (`*/api/*`) to the match-none conditions of the `bunny sites: serve the published deploy` rule, then add your own Override Origin URL rule for that path; deploys keep those exclusions. The pull zone caches responses for 30 days and ignores query strings, so give a dynamic route an Override Cache Time of `0` too. The dashboard currently rejects the serve rule's `/deploys/<id>/` path value, so make the edit through the API. Every publish warns about Override Origin URL rules whose paths the serve rule doesn't exclude, checks that the edge serves the new deploy, and warns when it can't confirm it within about 20 seconds.

| Flag                                   | Commands                                                                                 | Description                                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `--region`, `--domain`                 | `create`                                                                                 | Main storage region code (default `DE`); custom production domain to attach                                             |
| `--tier`                               | `create`                                                                                 | Storage tier, `hdd` or `ssd` (`ssd` is `DE` only); fixed once the site exists                                           |
| `--from-zone`                          | `create`                                                                                 | Import an existing storage zone (name or ID) and its pull zone instead of creating them                                 |
| `--site`                               | `deploy`, `ci init`, `deployments publish`, `deployments delete`                         | Site name or storage zone ID (defaults to the linked site)                                                              |
| `--build [cmd]`, `--env`, `--env-file` | `deploy`                                                                                 | Build before deploying (bare flag uses the configured or detected build); build-time env overrides                      |
| `--force`                              | `deploy`                                                                                 | Deploy even when the content is unchanged, and replace an existing `--deploy-id` without asking                         |
| `--deploy-id`                          | `deploy`                                                                                 | Identify the deploy yourself (release tag, catalog ID); case-sensitive, used exactly as given                           |
| `--spa`, `--no-spa`                    | `deploy`                                                                                 | Serve `index.html` for client-side routes, or the 404 page; beats `sites.spa` and framework detection, skips the prompt |
| `--previous`                           | `deployments publish`                                                                    | Publish the previous deploy (instant rollback)                                                                          |
| `--keep`                               | `deploy`, `deployments prune`                                                            | Number of recent deploys to keep (live and previous always kept); on `deploy` it overrides `sites.keep` for that run    |
| `--ssl`, `--wait`, `--force-ssl`       | `domains add`                                                                            | Issue SSL now; wait up to 10 minutes for DNS then issue it; `--no-force-ssl` keeps HTTP working                         |
| `--force-ssl`                          | `ssl`                                                                                    | Force HTTP→HTTPS on the system host; `--no-force-ssl` allows plain HTTP                                                 |
| `--framework`                          | `ci init`                                                                                | Framework preset for the workflow's build steps (default: detected)                                                     |
| `--force`                              | `ci init`                                                                                | Overwrite an existing workflow file                                                                                     |
| `--print`                              | `open`                                                                                   | Print the URL instead of opening a browser                                                                              |
| `--link`                               | `create`, `deploy`, `show`, `ci init`, `deployments list`, `deployments publish`         | Link the directory to the site; `--no-link` never links                                                                 |
| `--keep-storage`                       | `delete`                                                                                 | Delete the pull zone but keep the storage zone and its deploy files                                                     |
| `--force`, `-f`                        | `create --from-zone`, `deployments publish`/`prune`/`delete`, `domains remove`, `delete` | Skip the confirmation prompts                                                                                           |

### `bunny stream`

> **Preview**: `bunny stream` is in public preview; commands and flags may still change.

Manage bunny.net Stream through three resource groups: **`bunny stream libraries`** (the library itself: create, list, inspect, update, delete, plus its **`player`** and **`security`** settings; aliases `library`, `lib`), **`bunny stream videos`** (the videos inside one library, their **`captions`** files, and the paid `encode`, `transcribe`, and `smart`; alias `video`), and **`bunny stream collections`** (groups of videos within a library; alias `collection`). **`bunny stream link`** and **`unlink`** mirror `libraries link` and `unlink`, and **`bunny stream regions`** lists the region codes a library can replicate to. Library management uses the account API key on the core API; each library also carries its own Stream API key for the video-level API, which the CLI never prints unless you ask for it with `credentials`. Video commands use that per-library key, resolved automatically from the library, so there is nothing extra to configure. **`bunny stream import`** moves an existing video library in from another platform; see [below](#bunny-stream-import).

`libraries` commands take the library as an optional positional (name or numeric ID); every other stream command takes it as the `--lib`/`--library` flag, since their positional is the video GUID, the collection ID, or a local file path. When the library is omitted it resolves from the directory's linked library (`bunny stream link`, stored in `.bunny/stream.json`), then an interactive picker, which offers to link the directory to the picked library (destructive commands never offer it). Non-interactive runs (`--output json`, no TTY, or `--force`) error with a hint instead of prompting: pass a library or link the directory. A `videos`, `collections`, or `videos captions` command with no ID behaves the same way, offering a picker interactively and erroring otherwise. `videos upload [file]` and `videos captions add [file] [video] [lang]` offer the matching files in the working directory (or a typed path) when the file is omitted, and `videos fetch [url]` asks for the URL. `videos captions add` then asks for the language code, and `videos captions remove [video] [lang]` offers the video's caption languages to pick from; unattended runs need the video and the language.

After creating a library, `libraries create` offers to link the directory, to save `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY` and `BUNNY_STREAM_CDN_HOSTNAME` to `.env` (the names the [Stream examples](https://github.com/BunnyWay/examples/tree/main/stream) read), and to add videos straight away by importing from another platform or uploading a file. `--link`/`--no-link` and `--save-env`/`--no-save-env` answer the first two without prompting, and `--no-add-videos` skips the third; non-interactive runs skip anything not set by a flag. `--force` does the same in a terminal.

There is deliberately no `videos create`: a video is added either by uploading a local file with `videos upload`, or by handing bunny.net a URL to download with `videos fetch`.

```bash
# Libraries
bunny stream libraries list                          # ID, name, videos, storage, traffic, replication regions
bunny stream libraries create my-library             # interactive: prompts for the name when omitted
bunny stream libraries create my-library             # stored in DE (the fixed main region); in a terminal, asks whether to replicate (LA, NY preselected)
bunny stream libraries create my-library --replication-regions NY,LA   # DE + NY, LA without asking; pass DE alone for no replication
bunny stream libraries create my-library --encoding-tier premium --codecs x264,vp9   # premium encoding with extra codecs
bunny stream libraries create my-library --link --save-env   # link this directory and write BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY and BUNNY_STREAM_CDN_HOSTNAME to .env
bunny stream libraries create my-library --force     # no prompts, even in a terminal: DE only, not linked, no .env
bunny stream libraries show my-library               # details; API keys are never printed here, in any output format
bunny stream libraries update my-library             # interactive: edit name, resolutions, transcribing
bunny stream libraries update my-library --resolutions 720p,1080p      # set just the enabled resolutions
bunny stream libraries update my-library --transcribing --transcribing-languages en,de
bunny stream libraries update my-library --keep-original --mp4-fallback --content-tagging   # encoding settings
bunny stream libraries update my-library --add-replication-regions SYD   # add-only: regions can't be removed later
bunny stream libraries credentials my-library        # library ID + API key, masked by default
bunny stream libraries credentials my-library --show-secret --read-only   # reveal the read-only key
bunny stream libraries credentials my-library --rotate   # reset the API key (confirms first), then show the new one
bunny stream libraries credentials my-library --save-env   # write BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY and BUNNY_STREAM_CDN_HOSTNAME to .env
bunny stream regions                               # region codes: DE is the fixed main region, LA, NY the suggested replicas

# Player and security settings (per library)
bunny stream libraries player show my-library
bunny stream libraries player update my-library --color "#FF7755" --speeds 0.5,1.0,1.15,2.0 --heatmap
bunny stream libraries player update my-library --no-controls   # every player control off
bunny stream libraries player reset my-library       # back to the dashboard defaults; confirms first
bunny stream libraries security show my-library      # domains, tokens, direct play, DRM; token key masked
bunny stream libraries security update my-library --embed-token --block-direct-access --allow-referrer example.com
bunny stream libraries security update my-library --drm-basic   # MediaCage Basic DRM
bunny stream libraries security show my-library --rotate   # reset the token key (confirms first); signed URLs stop working
bunny stream libraries delete my-library             # confirms with the video count; --force skips it

# Link the working directory to a library so video commands can omit it (also `libraries link` / `unlink`)
bunny stream link my-library
bunny stream unlink

# Adding videos: upload a local file, or let bunny.net fetch a URL
bunny stream videos upload ./video.mp4              # linked library
bunny stream videos upload                          # interactive: pick a video file from the current directory
bunny stream videos upload ./video.mp4 --lib 12345 --title "Launch demo"
bunny stream videos upload ./video.mp4 --collection 8a7b6c5d-...      # straight into a collection
bunny stream videos fetch https://example.com/video.mp4 --lib 12345   # prompts for the URL when omitted
bunny stream videos fetch https://example.com/video.mp4 --header "Authorization: Bearer abc"

# Videos within a library (GUIDs come from `videos list`)
bunny stream videos list                            # ID, title, status, size, length, views, upload date
bunny stream videos list --lib 12345 --search launch   # a specific library, filtered by title
bunny stream videos list --collection 8a7b6c5d-...  # only one collection
bunny stream videos show 1a2b3c4d-...               # details, including the caption languages and the Direct Play URL
bunny stream videos update 1a2b3c4d-... --title "Launch demo"   # prompts for the title when omitted
bunny stream videos update 1a2b3c4d-... --chapters '[{"title":"Intro","start":0,"end":30}]'
bunny stream videos thumbnail 1a2b3c4d-... --file ./thumb.jpg   # or --url for bunny.net to download it
bunny stream videos resolutions 1a2b3c4d-...        # what is configured, encoded, and stored
bunny stream videos cleanup 1a2b3c4d-... --non-configured --dry-run   # preview a rendition cleanup
bunny stream videos stats 1a2b3c4d-...              # views and watch time (--heatmap, --play-data)
bunny stream videos embed 1a2b3c4d-... --expires 1h   # player embed URL, signed when embed tokens are on
bunny stream videos delete 1a2b3c4d-...             # confirms first; --force skips it

# Collections group a library's videos
bunny stream collections list                       # ID, name, videos, size
bunny stream collections create Tutorials           # interactive: prompts for the name when omitted
bunny stream collections show 8a7b6c5d-...
bunny stream collections update 8a7b6c5d-... --name Guides
bunny stream collections delete 8a7b6c5d-...        # deletes the videos inside it too; confirms first

# Caption files on one video (manual captions, not the paid transcription)
bunny stream videos captions add ./captions.vtt 1a2b3c4d-... en --label "English"
bunny stream videos captions add                    # interactive: pick the .vtt/.srt file, the video, then the language
bunny stream videos captions remove 1a2b3c4d-... en        # confirms first; --force skips it

# Paid operations
bunny stream libraries update my-library --encoding-tier premium --codecs x264,vp9   # switch the library to premium encoding
bunny stream videos encode 1a2b3c4d-...             # re-encode one video with the current settings
bunny stream videos transcribe 1a2b3c4d-... --target-languages en,de   # $0.10 per language-minute
bunny stream videos smart 1a2b3c4d-... --title --chapters   # offers to transcribe first if the video has no captions
```

Deleting a library deletes all of its videos, and deleting the linked library also removes the stale `.bunny/stream.json`. `--force` is required for non-interactive deletes, cleanups, and unlinks; without it, a run that cannot prompt exits with an error instead of hanging. On destructive and paid commands `--force` also disables the pickers, so it can never act on something you did not name.

`libraries create` and `libraries update` share the encoding and transcribing flags, and `update` sends only the fields you pass, leaving every other setting untouched. With no flags at all, `update` opens a small interactive editor (name, enabled resolutions, transcribing) prefilled with the library's current values; unattended runs need at least one flag.

A local upload happens in two steps: the video entry is created first, then the file's bytes are sent to it. If the byte upload fails, the CLI checks the video's status: an entry that never received bytes is deleted so a retry does not leave orphans behind, while anything that may already hold the upload (including a status the CLI could not read) is kept, with a warning naming its GUID, since a lost response does not mean the bytes were rejected. Encoding continues on bunny.net after the command returns, so the reported status is usually `Uploaded` or `Processing` rather than `Finished`.

Files over 2 GB switch to resumable uploads (TUS) automatically, with no extra flag: the file goes up in 64 MiB chunks, and a chunk that fails is retried from the offset the server reports it actually holds, so a blip in the middle of a large upload does not restart the whole transfer. The spinner reports progress as it goes. Resume state lives only in the running command, so a cancelled upload starts over on the next run. Every other flag behaves identically on both paths.

`videos fetch` uses bunny.net's server-side fetch instead: the origin is downloaded by bunny.net, not by the CLI, so nothing is transferred through your machine and the command returns as soon as the fetch is queued. Use `--header` (repeatable, `"Name: value"`) for an origin that needs authentication. That endpoint answers with a status rather than a video, so `fetch` reports no video ID or Direct Play URL: the video appears in `bunny stream videos list` once it has been fetched and encoded, titled after the remote file name unless `--title` says otherwise.

`videos cleanup` deletes encoded renditions, MP4 fallbacks, or the stored original, and needs at least one selector so it can never look like a no-op success. Start with `--dry-run`, which lists each rendition, MP4 file, or original that would go (worked out from the video's resolutions, since the API's dry run only returns a status), names any `--resolutions` the video doesn't have, deletes nothing, and skips the confirmation. A real run lists the same items in its confirmation, and a selection that matches nothing deletes nothing. `--output json` adds a `plan` with `items` and `notPresent`.

A video moves in or out of a collection with `videos update --collection <id>` (an empty value clears it). Creating a collection is free, but deleting one is not just removing a label: the API deletes every video inside it as well, so the confirmation prompt names the count that is about to go. Move the videos you want to keep out of the collection first (`videos update --collection ""` clears it), then delete it. `videos upload` and `videos fetch` can drop a video straight into a collection at ingest, and both also accept `--thumbnail-time <ms>` to pick the main thumbnail from a frame while the video is being ingested. `videos thumbnail` replaces the image afterwards, from a URL or a local file.

`videos captions add` reads a local `.vtt` or `.srt`, sends it inline, and reports what the API's validator says: a rejected file lists what is wrong, and an accepted file with non-breaking issues prints them as warnings. These are captions you wrote yourself, unrelated to the paid transcription below.

Switching a library to `--encoding-tier premium` bills each output codec per minute of encoded video, and three commands cost money and say so before they run. `stream videos encode` regenerates every output for one video at the encoding rate. `stream videos transcribe` is billed at $0.10 per language-minute of audio, counting the source-language transcript and each target language once. Before it runs, it prints an estimate: exact with `--source-language`, and a range without it, because the auto-detected spoken language adds one more language unless it matches a target. If the library transcribes automatically, a fresh upload is transcribed on its own once encoding finishes, so `stream videos transcribe` warns you while a video is still encoding that running it on top may bill the transcription twice. A re-encode reuses the existing transcription and only transcribes again, at the same rate, when the library's transcribing languages have changed since; `stream videos encode` says so and shows what that would cost. `stream videos smart` generates a title, description, chapters, or moments from the transcript, and needs at least one of those flags. Its `--source-language` names the caption track to read: captions made by transcription are labelled `<code>-auto` (for example `en-auto`), uploaded caption files use the plain code, and `en` falls back to `en-auto` when that is the only English track. Without the flag, `smart` reads the video's only track or its single `-auto` transcript, and asks which to use when there are several (unattended runs stop and ask for `--source-language`) instead of letting the API take the first one. When the video has no captions yet, `smart` never transcribes silently: it shows the estimated cost (video minutes × the source language plus the library's default languages × $0.10) and asks whether to transcribe first. Saying yes sends one transcribe request carrying the same generate flags, so the fields come from the new transcript; saying no sends nothing, and `stream videos captions add` covers captions you already have. Unattended runs can't answer the prompt, so they stop with the cost unless `--transcribe` approves it up front. `--overwrite` on `stream videos transcribe` overwrites the existing transcription and overrides the library defaults (it is sent as the API's force flag), and disables the pickers. On `stream videos smart`, `--force` only disables the pickers and never approves a transcription.

Every command that operates inside a library accepts `--lib <library-id>` (alias `--library`) and falls back to the linked directory, so none of the tables below repeat it.

Library flags (`bunny stream libraries ...`):

| Flag                                                                                                      | Commands                                             | Description                                                                                                                   |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--name`                                                                                                  | `update`                                             | New library name (`create` takes the name as its positional)                                                                  |
| `--replication-regions`                                                                                   | `create`                                             | Replicas besides DE; omitted asks in a terminal, none otherwise; can't be removed later                                       |
| `--add-replication-regions`                                                                               | `update`                                             | Add regions later; add-only, since regions can't be removed                                                                   |
| `--mp4-fallback`, `--early-play`, `--keep-original`, `--multi-audio` (and `--no-` forms)                  | `create`, `update`                                   | Encoding settings; `--early-play` needs originals and exposes them                                                            |
| `--content-tagging` / `--no-content-tagging`                                                              | `update`                                             | Machine-learning content tagging (not accepted at create time)                                                                |
| `--player-version` (`1` \| `2`)                                                                           | `create`                                             | Player to start with: 1 = legacy, 2 = current                                                                                 |
| `--encoding-tier` (`free` \| `premium`)                                                                   | `create`, `update`                                   | Encoding tier; premium adds JIT encoding and extra codecs                                                                     |
| `--jit` / `--no-jit`                                                                                      | `create`, `update`                                   | Just-in-time encoding                                                                                                         |
| `--codecs`                                                                                                | `create`, `update`                                   | Output codecs, comma-separated: `x264`, `vp9`, `hevc`, `av1` (all but `x264` need premium)                                    |
| `--resolutions`                                                                                           | `create`, `update`                                   | Enabled resolutions, comma-separated: `240p` through `2160p`                                                                  |
| `--transcribing` / `--no-transcribing`                                                                    | `create`, `update`                                   | Automatic audio transcribing (billed per use)                                                                                 |
| `--transcribing-languages`                                                                                | `create`, `update`                                   | Output caption languages, comma-separated (e.g. `en,de`); checked against the live language list                              |
| `--transcribing-title`, `--transcribing-description`, `--transcribing-chapters`, `--transcribing-moments` | `create`, `update`                                   | Generate each field from the transcript                                                                                       |
| `--read-only`, `--show-secret`                                                                            | `credentials`                                        | Use the read-only key; reveal the key (masked by default)                                                                     |
| `--rotate`                                                                                                | `credentials`                                        | Reset the key (or the read-only key with `--read-only`), then show the new one                                                |
| `--save-env` / `--no-save-env`                                                                            | `create`, `credentials`                              | Save `BUNNY_STREAM_LIBRARY_ID`, the shown API key and `BUNNY_STREAM_CDN_HOSTNAME` to `.env` without asking, or skip the offer |
| `--no-add-videos`                                                                                         | `create`                                             | Skip the offer to import or upload videos                                                                                     |
| `--force`, `-f`                                                                                           | `update`, `unlink`, `delete`, `credentials --rotate` | Skip the prompts (required when there is no TTY to answer them)                                                               |

Player flags (`bunny stream libraries player update`):

| Flag                                                                               | Description                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `--language`                                                                       | Player UI language (ISO 639-1), checked against the live language list                                     |
| `--font`, `--color`                                                                | Font family and primary control colour (hex)                                                               |
| `--caption-color`, `--caption-background`, `--caption-size`                        | Captions appearance                                                                                        |
| `--controls`                                                                       | Controls to show, comma-separated; alone it restores the defaults; `--no-controls` turns every control off |
| `--speeds`                                                                         | Playback speeds, comma-separated: presets 0.25–4 or custom values like 1.15                                |
| `--custom-html`                                                                    | File with custom HTML/CSS for the player head                                                              |
| `--heatmap`, `--remember-position`, `--compact-controls`, `--captions-in-playlist` | On/off toggles (with `--no-` forms)                                                                        |
| `--legacy-player` / `--no-legacy-player`, `--player-version`                       | Legacy (1) or current (2) player                                                                           |

`player reset` restores the dashboard defaults: `en`, Rubik, `#FF7755`, white captions on black at 20, the default controls and speeds. It confirms first; `--force` skips that.

Security flags (`bunny stream libraries security update`):

| Flag                                            | Description                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `--direct-play`                                 | Allow playback from the direct video URL                                 |
| `--allow-referrer`, `--remove-allowed-referrer` | Allowed domains (repeatable; wildcards like `*.example.com`)             |
| `--block-referrer`, `--remove-blocked-referrer` | Blocked domains (repeatable)                                             |
| `--block-direct-access`                         | Block requests with no `Referer` header                                  |
| `--embed-token`, `--cdn-token`, `--token-ip`    | Embed view tokens, CDN tokens, and binding CDN tokens to the viewer's IP |
| `--drm-basic`                                   | MediaCage Basic DRM; libraries on Enterprise DRM are refused             |

All boolean flags take `--no-` forms. `security update` sends the settings in one request, then each domain change on its own; changes already in place are skipped, and if one fails the command stops, reports what landed, and exits non-zero, so re-running the same command is safe. CDN token state and the token key are read from the library's linked Pull Zone. `security show --rotate` resets the token key used for both CDN and embed view tokens, after a confirmation that `--force` skips; every signed URL issued with the old key stops working. `videos embed` signs with that key when embed tokens are on.

Video flags (`bunny stream videos ...`):

| Flag                                                                                                       | Commands                            | Description                                                                           |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------- |
| `--title`                                                                                                  | `upload`, `fetch`, `update`         | Video title; defaults to the file name (or the remote file name), prompts on `update` |
| `--collection`                                                                                             | `upload`, `fetch`, `list`, `update` | Collection ID to put the video in, or to filter the listing by                        |
| `--thumbnail-time`                                                                                         | `upload`, `fetch`                   | Video time in milliseconds to grab the main thumbnail from at ingest                  |
| `--header`                                                                                                 | `fetch`                             | Header to send with the fetch as `"Name: value"`; repeatable                          |
| `--search`                                                                                                 | `list`                              | Only list videos matching this search term                                            |
| `--chapters`, `--moments`                                                                                  | `update`                            | Replace the chapter or moment list with a JSON array                                  |
| `--url`, `--file`                                                                                          | `thumbnail`                         | Thumbnail image to download or upload; exactly one is required                        |
| `--resolutions`, `--non-configured`, `--all`, `--original`, `--mp4`, `--outputs` (`hls` \| `mp4` \| `all`) | `cleanup`                           | What to delete; at least one selector is required                                     |
| `--dry-run`                                                                                                | `cleanup`                           | List what would be deleted, deleting nothing                                          |
| `--heatmap`, `--play-data`                                                                                 | `stats`                             | Show the watch heatmap or the playback data instead of the statistics                 |
| `--from`, `--to`, `--hourly`                                                                               | `stats`                             | Statistics range (UTC) and bucket size                                                |
| `--force`, `-f`                                                                                            | `delete`, `cleanup`                 | Skip the prompts (required when there is no TTY to answer them)                       |

Collection and caption flags:

| Flag            | Commands                                       | Description                                                     |
| --------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| `--name`        | `collections update`                           | New collection name (`create` takes the name as its positional) |
| `--search`      | `collections list`                             | Only list collections matching this search term                 |
| `--label`       | `videos captions add`                          | Label shown in the player (defaults to the language code)       |
| `--force`, `-f` | `collections delete`, `videos captions remove` | Skip the prompts (required when there is no TTY to answer them) |

Paid video command flags (`bunny stream videos ...`):

| Flag                                                                                      | Commands     | Description                                                                                                  |
| ----------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------ |
| `--target-languages`, `--source-language`                                                 | `transcribe` | Target languages (comma-separated) and the language spoken in the video                                      |
| `--generate-title`, `--generate-description`, `--generate-chapters`, `--generate-moments` | `transcribe` | Also generate each field from the new transcript                                                             |
| `--title`, `--description`, `--chapters`, `--moments`                                     | `smart`      | What to generate; at least one is required                                                                   |
| `--source-language`                                                                       | `smart`      | Caption track to read, e.g. `en`; auto-generated tracks are `<code>-auto` (`en` falls back to `en-auto`)     |
| `--transcribe`                                                                            | `smart`      | Transcribe a captionless video first without asking (paid); required to do so unattended                     |
| `--overwrite`                                                                             | `transcribe` | Overwrite the existing transcription and override the library's transcribing defaults (the API's force flag) |
| `--force`, `-f`                                                                           | `smart`      | Disable the library and video pickers, so nothing is guessed                                                 |

#### `bunny stream import`

Move an existing video library into Stream from **Vimeo**, **AWS S3**, **Wistia**, **Mux**, **Cloudflare Stream**, **JW Player**, or **Brightcove**. bunny.net fetches every file straight from the source over a URL, so nothing passes through your machine: the command hands each video to Bunny, tags it, and returns as soon as they are all queued. Encoding then happens on Bunny's side; `bunny stream import status` shows how far it has got, and `--wait` keeps the command running until every video is encoded. The destination library is the `--library` flag (alias `--lib`), a library name or ID; omitted, it resolves from the directory's linked library (`.bunny/stream.json`), then an interactive picker, which first asks whether to import into a new or an existing library (a new one prompts for its name and replication regions) and offers to link the directory to the library you pick (neither on `--dry-run`; `--resume` never creates one).

```bash
bunny stream import                                  # interactive: pick the library, the source, and enter credentials
bunny stream import --library 12345 --source vimeo --dry-run   # show the plan: folders, videos, what is already imported
bunny stream import --library 12345 --source vimeo       # confirms, then imports
bunny stream import list --source vimeo                       # browse the source's folders and their IDs
bunny stream import list --source vimeo --videos              # every video, with its folder, duration, and size
bunny stream import --library 12345 --source vimeo --folder 987654   # one Vimeo project only
bunny stream import --library 12345 --source s3 --bucket my-videos --prefix 2024/ --force   # unattended
bunny stream import --library 12345 --source vimeo --wait     # stay until Bunny has encoded every video
bunny stream import --library 12345 --source vimeo --resume   # continue an interrupted or partly failed run
bunny stream import status --library 12345 --source vimeo     # what Bunny has finished, is encoding, or failed
```

Source folders (Vimeo and Wistia projects, Brightcove folders, the first level of S3 prefixes) become collections of the same name, created when missing. Every imported video carries a per-source metaTag (`vimeoId`, `s3Source`, `wistiaId`, `muxAssetId`, `cfStreamId`, `jwPlayerId`, `brightcoveId`), and that tag is how a re-run knows what to skip, so running the import twice never duplicates a video. A re-run also looks at what Bunny did with each tagged video: finished ones are skipped, ones still fetching or encoding are reported and left alone, and ones Bunny failed on are imported again (the failed copy stays in the library). A video Bunny holds from a run that died before tagging it is recognised from the saved state and tagged rather than fetched twice. `--folder` is rejected for Mux, Cloudflare Stream, and JW Player, which have no folder concept. The CLI also recognises videos imported by [vimeo2bunny](https://www.npmjs.com/package/vimeo2bunny), which writes the same `vimeoId` tag in the same format, so switching tools mid-migration imports nothing twice.

**Large imports.** When bunny.net's fetch of a video fails with HTTP 422 or 503, the failure reads "Import failed, try slowing down the import using delay or concurrency", and the import widens the gap between videos by itself, from 15 seconds up to 2 minutes, once they start (a burst of failures counts once), and narrows it again after 10 videos in a row are handed over. An import of more than 500 Vimeo videos is paced up front: `--concurrency 2 --delay 10 --request-timeout 120`, at most 360 videos an hour. A `--resume` counts the videos already imported, so the rest of a large import keeps that pace. The CLI says so before you confirm, with an estimate of how long the hand-off takes; any of those flags you pass wins, with a warning when it is more aggressive than recommended. After such failures, the end-of-run summary suggests resuming with `--concurrency 1 --delay 30`, and the in-run retry offer uses that pace itself. `--processing-timeout` (default 3600) already covers long encodes and is not changed. `--output json` reports the settings used under `pacing`, in the same shape for a plan and a run.

Source credentials come from environment variables, listed below and in `bunny stream import --help`. Interactively, the command prompts only for required values that no variable or flag sets (secrets masked; optional values fall back to their defaults without a prompt), then, once the source accepts them, offers to save what you typed for the active profile, so later runs and `--resume` skip the prompts. Saved values go to `$XDG_CONFIG_HOME/bunnynet/stream-import-credentials.json` (default `~/.config/...`), a file readable only by you and separate from the shared CLI config. They sit under the environment, which always wins, and are removed only when the source rejects them, so the next run prompts again; a timeout, rate limit, or outage keeps them. Decline, and it names the variables to set. Unattended runs (`--output json`, no TTY) fail naming the missing variables instead. With `--source` omitted, the command uses the one source whose credentials are all set; otherwise it prompts for a choice, or errors when unattended.

| Source       | Variables                                                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vimeo`      | `VIMEO_ACCESS_TOKEN` (scopes `public`, `private`, `video_files`; downloads need a Standard plan or above)                                                                                                                                                           |
| `s3`         | `S3_BUCKET`, `AWS_REGION` (or `AWS_DEFAULT_REGION`; defaults to `us-east-1`); optional `S3_PREFIX`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `S3_PRESIGNED_URL_TTL`, `S3_ENDPOINT` (or `AWS_ENDPOINT_URL_S3`) for S3-compatible providers |
| `wistia`     | `WISTIA_ACCESS_TOKEN`                                                                                                                                                                                                                                               |
| `mux`        | `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`                                                                                                                                                                                                                                  |
| `cloudflare` | `CLOUDFLARE_API_TOKEN` (Stream:Edit), `CLOUDFLARE_ACCOUNT_ID`                                                                                                                                                                                                       |
| `jwplayer`   | `JWPLAYER_API_KEY` (v2), `JWPLAYER_SITE_ID`                                                                                                                                                                                                                         |
| `brightcove` | `BRIGHTCOVE_CLIENT_ID`, `BRIGHTCOVE_CLIENT_SECRET` (CMS video read), `BRIGHTCOVE_ACCOUNT_ID`                                                                                                                                                                        |

For S3, leave both AWS keys unset to use the default AWS credential chain (instance roles, `~/.aws`); setting only one of them is an error. Point `S3_ENDPOINT` at an S3-compatible provider to import from it, in which case download URLs must be on that host. bunny.net fetches objects through pre-signed URLs, so the IAM policy needs `s3:ListBucket` and `s3:GetObject`. Only keys with a video extension are imported, and `.ts` only with `--include-ts` (or `S3_INCLUDE_TS=true`); `--bucket`, `--prefix`, and `--url-ttl` override the variables for one run.

Progress is saved after every status change to `$XDG_STATE_HOME/bunnynet/stream-import/<account>/<source>-<library>.json` (default `~/.local/state/...`), one file per account, source, and library. A run that is interrupted, or finishes with failures, is resumed with `--resume`, which retries the failed videos, works the outstanding ones, and re-asserts the metaTag on any video that was fetched but not yet tagged. A run with videos still encoding exits 0 and stays open in the state file until `status` sees them finish. A resume keeps the `--folder` scope the run started with unless you pass a different one. `--dry-run` prints the plan and writes nothing: no state file, no directory link, nothing in the library. With `--output json`, every document carries an `outcome`. A run that stops before importing prints `{ outcome, library, source, folder, dryRun, truncated, summary }`, with `outcome` one of `no_videos`, `nothing_new`, or `dry_run`; `summary.processingOnBunny` counts videos Bunny is still encoding, and the name lists stop at 10000 (`truncated` says when). A run that imports prints `{ outcome, library, source, folder, dryRun, status, waited, queued, completed, processing, failed, collections, warnings, statePath, elapsedMs }`, with `outcome` `imported`, or `paused` when Ctrl-C stopped it (then `library` and `statePath` are null if it stopped before reaching them), where `processing` counts this run's journal entries still encoding and each `failed` entry is `{ name, sourceId, error }`; declining the confirmation prints nothing. The confirmation before a real import defaults to No and needs `--force` when there is no TTY to answer it. After you confirm, the import walks the source a second time rather than reusing the plan, and, for a whole-source run without `--folder` or `--resume`, warns if the number of new videos it queued differs from the one you confirmed. Ctrl-C once the run starts stops queuing, saves progress, prints the `--resume` command, and exits 130; a second Ctrl-C exits at once. `status` leaves the state file alone while an import is running against it. A run with failed videos exits 1 and lists them, with the reason Bunny gave when it reported one; in a terminal it then offers to retry them straight away (skipped with `--force`). `--resume` does not retry a video Bunny rejected for a reason the same file cannot get past (over its limits, an invalid framerate, a corrupt original), one no longer listed at the source, or one that has failed 3 times; a plain re-run skips the rejected ones too rather than adding another broken copy. `--clean-failed` retries all of them, deleting the failed copies first so they do not pile up in the library, and `--retry-stalled` deletes and fetches again videos stuck at zero bytes; the confirmation says when a run will delete. Videos the source reports as beyond Bunny's limits (longer than 72 hours, or above 2160p where the source reports resolution: Vimeo, Wistia, Cloudflare Stream) are flagged before you confirm. Calls to Bunny retry rate limits, and reads also retry on a 5xx, so one bad gateway does not end the run. On a library with JIT encoding, a video counts as imported once its JIT playlists exist.

| Flag                                | Description                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--library`, `--lib`                | Destination video library name or ID (defaults to the linked library)                                                          |
| `--source`, `-s`                    | Source platform: `vimeo`, `s3`, `wistia`, `mux`, `cloudflare`, `jwplayer`, `brightcove`                                        |
| `--folder`                          | Import one source folder only (Vimeo, S3, Wistia, Brightcove)                                                                  |
| `--dry-run`                         | Print the plan without importing                                                                                               |
| `--resume`                          | Continue the saved import for this source and library                                                                          |
| `--wait`                            | Stay until Bunny has encoded every video, with live progress; the default returns once they are queued                         |
| `--force`, `-f`                     | Skip the confirmation prompt (required when there is no TTY)                                                                   |
| `--concurrency`, `-c`               | Videos imported in parallel, 1 to 20 (default 3; 2 for a large Vimeo import)                                                   |
| `--delay`                           | Seconds between starting two videos, 0 to 600 (default 0; 10 for a large Vimeo import), to slow the import down                |
| `--bucket`, `--prefix`, `--url-ttl` | S3 overrides for the bucket, key prefix, and pre-signed URL lifetime in seconds (3600 to 604800)                               |
| `--include-ts`                      | S3: import `.ts` files too; off by default because HLS buckets hold thousands of `.ts` segments                                |
| `--clean-failed`                    | Delete a video's failed Bunny copies before importing it again, and retry videos Bunny rejected or that failed 3 times         |
| `--retry-stalled`                   | Delete and import again videos stuck at zero bytes on Bunny past the 30 minute stall threshold                                 |
| `--request-timeout`                 | Seconds before one HTTP request gives up, 1 to 3600 (default 30; 120 for a large Vimeo import)                                 |
| `--video-timeout`                   | Seconds before one video's hand-off to Bunny, or its encode wait with `--wait`, gives up, 60 to 86400 (default 5400)           |
| `--processing-timeout`              | With `--wait`, seconds to wait for Bunny to encode one video, 60 to 86400 (default 3600); raises `--video-timeout` when larger |

`bunny stream import list` browses a source before importing: with no flags it prints each folder's ID, name, and video count, the IDs `--folder` takes; `--videos` lists every video instead, and `--folder <id>` lists the videos in one folder. It resolves the source and its credentials the same way an import does, takes the S3 `--bucket` and `--prefix` overrides, needs no library, and prints `{ source, supportsFolders, folders, uncategorized, videos, truncated }` with `--output json`.

`bunny stream import status` reads the saved run for the library (and `--source`, when more than one platform has been imported into it), asks Bunny for the current state of every video it queued, and prints one row each: Bunny's status, encode percentage, size, and when it was queued. A video still processing with no data after 30 minutes is marked `(stalled?)`: Bunny gives no signal for a fetch that died silently, so that is the cue to re-run the import with `--retry-stalled`, which deletes and fetches it again. It exits 1 when any video has failed, so it doubles as a poll in scripts. With `--output json` it prints `{ library, source, status, completed, processing, failed, stalled, stalledAfterMinutes, saved, videos }`, one `videos` row per queued video.

### `bunny apps`

> **Preview**: `bunny apps` is in public preview; commands and flags may still change.
>
> **Experimental**: the `bunny.jsonc` format is extremely experimental and can change at any time, including in patch releases.

Deploy container apps to Magic Containers. An app is one or more containers sharing a localhost network, created from a committed `bunny.jsonc`. The live app is the source of truth: each setting has its own command, and `bunny.jsonc` is optional once the app exists. The first `bunny apps deploy` walks through setup: build from local source (using your `Dockerfile` or a generated one), pick an image from a connected registry, or deploy an image URL.

```bash
bunny apps deploy                          # first run walks through setup; later runs only update images
bunny apps deploy ghcr.io/myorg/api:v1.2   # deploy a pre-built image
bunny apps deploy --dockerfile             # build the local Dockerfile, push, and deploy
bunny apps scale --min 1 --max 3           # change scaling on the live app
bunny apps regions set DE UK               # change where the app runs
bunny apps console                         # open a shell in a running container
bunny apps console -- whoami               # run one command in it
bunny apps pull                            # write the live app's settings to bunny.jsonc
```

See [APPS.md](src/commands/apps/APPS.md) for every `bunny apps` command, flag, and the `bunny.jsonc` reference.

### `bunny sandbox`

Manage on-demand cloud sandbox environments backed by Bunny Magic Containers. Each sandbox is a fully isolated Ubuntu container with Node.js, Bun, Python (plus `uv`), the bunny CLI, and Claude Code pre-installed, alongside the tooling agents reach for: `git`, `gh`, `ripgrep`, `fd`, `jq`, `tmux`, `sqlite3`, `tree`, and `fzf`. A 10 GB persistent volume is mounted at `/workplace`, your default working directory.

`/workplace/bin` is included in the PATH, so anything you put there runs by name after a redeploy without an absolute path.

Claude Code is pre-installed but needs your own Anthropic credentials before it can do anything: pass an API key at create time (prefer `--env-file .env` so the key stays out of your shell history), or run `claude` inside the sandbox and complete the login prompt it prints. Both survive restarts and redeploys: baked env vars live on the container, and config and credentials are pinned to the persistent volume — `/workplace/.claude` for Claude Code, and `/workplace/.config` for the bunny CLI and `gh`.

Sandbox credentials (app ID, SSH endpoint, agent token) are stored in the CLI's local config file (`~/.config/bunnynet.json` by default) so you can reconnect without re-creating.

#### `bunny sandbox create`

Create and start a new sandbox. Waits for the container's SSH port to become reachable before returning.

```bash
# Create a sandbox with the default name "sandbox"
bunny sandbox create

# Create a named sandbox
bunny sandbox create my-sandbox

# Create in a specific region
bunny sandbox create my-sandbox --region NY

# Bake in environment variables (persisted for the sandbox's lifetime)
bunny sandbox create my-sandbox -e NODE_ENV=production -e PORT=8080
bunny sandbox create my-sandbox --env-file .env

# Give Claude Code your Anthropic API key at create time (.env holds ANTHROPIC_API_KEY)
bunny sandbox create my-sandbox --env-file .env
```

| Flag         | Alias | Description                                        | Default |
| ------------ | ----- | -------------------------------------------------- | ------- |
| `--region`   |       | Region ID to deploy in (e.g. `AMS`, `NY`, `LA`, …) | `AMS`   |
| `--env`      | `-e`  | Environment variable as `KEY=VALUE` (repeatable)   |         |
| `--env-file` |       | Load environment variables from a dotenv file      |         |

Variables set at creation are baked into the container and persist across restarts. Values from `--env` override those loaded from `--env-file`. To change them later, use [`bunny sandbox env`](#bunny-sandbox-env).

Once ready, the output shows the app ID and SSH address. Public URLs come later via [`bunny sandbox url add`](#bunny-sandbox-url-add).

#### `bunny sandbox list`

List all sandboxes saved in your local config.

```bash
bunny sandbox list
bunny sandbox ls          # alias
```

Columns: Name, App ID, SSH.

#### `bunny sandbox delete`

Delete a sandbox and permanently destroy the underlying Magic Containers app.

```bash
bunny sandbox delete my-sandbox

# Skip the confirmation prompt
bunny sandbox delete my-sandbox --force
bunny sandbox rm my-sandbox -f   # alias
```

| Flag      | Alias | Description              | Default |
| --------- | ----- | ------------------------ | ------- |
| `--force` | `-f`  | Skip confirmation prompt | `false` |

#### `bunny sandbox exec`

Run a shell command inside a sandbox over SSH. Defaults to `/workplace` as the working directory.

```bash
# Run a command
bunny sandbox exec my-sandbox ls -la

# Run in a different directory
bunny sandbox exec my-sandbox --cwd /tmp env

# Pipe-friendly: exit code is propagated
bunny sandbox exec my-sandbox -- cat /etc/os-release

# Inject temporary environment variables for this command only
bunny sandbox exec my-sandbox --env DEBUG=1 -- node app.js
bunny sandbox exec my-sandbox --env-file .env -- printenv

# Give up after 30 seconds (exit code 124)
bunny sandbox exec my-sandbox --timeout 30 -- bun run build
```

| Flag         | Alias | Description                                                     | Default      |
| ------------ | ----- | --------------------------------------------------------------- | ------------ |
| `--cwd`      |       | Working directory inside the sandbox                            | `/workplace` |
| `--env`      |       | Environment variable as `KEY=VALUE` (repeatable)                |              |
| `--env-file` |       | Load environment variables from a dotenv file                   |              |
| `--timeout`  |       | Close the SSH connection and exit `124` after this many seconds |              |

Variables passed here apply only to that single command and are **not** persisted. For persistent variables, use [`bunny sandbox env`](#bunny-sandbox-env).

#### `bunny sandbox files`

Manage files inside a sandbox over SFTP. A bare sandbox name targets `/workplace`; use `<sandbox>:<path>` for a specific directory (relative paths resolve against `/workplace`).

```bash
# List /workplace
bunny sandbox files list my-sandbox
bunny sandbox files ls my-sandbox    # alias

# List a specific directory
bunny sandbox files list my-sandbox:/workplace/src
bunny sandbox files list my-sandbox:src

# Machine-readable listing (name, type, size, mode)
bunny sandbox files list my-sandbox --output json
```

Columns: Name, Type (`file`/`directory`/`symlink`/`other`), Size, Mode (octal permissions).

Copy a single file between your machine and a sandbox with `cp`. Exactly one of the two paths must reference a sandbox as `<sandbox>:<path>`; the other is a local path.

```bash
# Upload a file into the sandbox
bunny sandbox files cp ./app.js my-sandbox:/workplace/app.js

# Upload relative to /workplace
bunny sandbox files cp ./app.js my-sandbox:app.js

# An existing remote directory (or a trailing slash) keeps the source filename
bunny sandbox files cp ./app.js my-sandbox:/workplace/src

# Download a file from the sandbox
bunny sandbox files cp my-sandbox:/workplace/out.log ./out.log

# Download into an existing directory (keeps the source filename)
bunny sandbox files cp my-sandbox:/workplace/out.log ./logs/
```

Uploads preserve the local file's Unix mode, so executables stay executable. Only single files are supported: directory and sandbox-to-sandbox copies are not.

`cp` used to live at `bunny sandbox cp`. That path now errors with the equivalent `bunny sandbox files cp` command to run instead.

#### `bunny sandbox ssh`

Open a full interactive SSH session. Drops you into a bash shell at `/workplace`. Type `exit` or press Ctrl-D to close.

```bash
bunny sandbox ssh my-sandbox

# Set temporary environment variables for the session
bunny sandbox ssh my-sandbox -e DEBUG=1 --env-file .env
```

| Flag         | Alias | Description                                      | Default |
| ------------ | ----- | ------------------------------------------------ | ------- |
| `--env`      | `-e`  | Environment variable as `KEY=VALUE` (repeatable) |         |
| `--env-file` |       | Load environment variables from a dotenv file    |         |

Variables apply only to the session and are not persisted.

#### `bunny sandbox url`

Manage public CDN endpoints for ports running inside a sandbox. Useful for exposing a dev server or API to the internet.

##### `bunny sandbox url add`

Expose a container port as a public HTTPS endpoint. Waits until the URL is provisioned and prints it.

```bash
# Expose port 3000 (endpoint named "port-3000")
bunny sandbox url add my-sandbox 3000

# Custom endpoint name
bunny sandbox url add my-sandbox 8080 --label my-api
```

| Flag      | Description                   | Default       |
| --------- | ----------------------------- | ------------- |
| `--label` | Display name for the endpoint | `port-<port>` |

##### `bunny sandbox url list`

List all user-created endpoints for a sandbox (built-in `api` and `ssh` endpoints are hidden).

```bash
bunny sandbox url list my-sandbox
bunny sandbox url ls my-sandbox    # alias
```

Columns: ID, Name, Type, Port, URL.

##### `bunny sandbox url remove`

Remove a public endpoint by name.

```bash
bunny sandbox url remove my-sandbox port-3000

# Skip confirmation
bunny sandbox url remove my-sandbox my-api --force
bunny sandbox url rm my-sandbox my-api -f   # alias
```

| Flag      | Alias | Description              | Default |
| --------- | ----- | ------------------------ | ------- |
| `--force` | `-f`  | Skip confirmation prompt | `false` |

#### `bunny sandbox env`

Manage a sandbox's **persistent** environment variables, the ones baked into the container. Unlike the temporary `--env` passed to `exec`/`ssh`, these survive across sessions. Changing them redeploys the sandbox with the new environment (running processes restart).

##### `bunny sandbox env set`

Set one or more persistent variables, merging with the existing set.

```bash
# Set a single variable
bunny sandbox env set my-sandbox NODE_ENV=production

# Set several at once
bunny sandbox env set my-sandbox API_URL=https://api.example.com LOG_LEVEL=debug

# Load from a dotenv file
bunny sandbox env set my-sandbox --env-file .env
```

| Flag         | Description                                   | Default |
| ------------ | --------------------------------------------- | ------- |
| `--env-file` | Load environment variables from a dotenv file |         |

##### `bunny sandbox env list`

List the sandbox's persistent variables. The internal `AGENT_TOKEN` is hidden.

```bash
bunny sandbox env list my-sandbox
bunny sandbox env ls my-sandbox    # alias
```

Columns: Name, Value.

##### `bunny sandbox env remove`

Remove one or more persistent variables. Names that are not set are reported and skipped; if none match, the command errors and nothing is redeployed.

```bash
bunny sandbox env remove my-sandbox NODE_ENV
bunny sandbox env rm my-sandbox API_URL LOG_LEVEL    # alias
bunny sandbox env unset my-sandbox API_URL           # alias
```

### `bunny api`

Make a raw authenticated HTTP request to any bunny.net API endpoint. Auth is handled automatically via your configured API key.

```bash
# List pull zones
bunny api GET /pullzone

# Get a specific pull zone
bunny api GET /pullzone/12345

# List databases
bunny api GET /database/v2/databases

# Create a database with a JSON body
bunny api POST /database/v2/databases --body '{"name":"test","storage_region":"DE","primary_regions":["DE"]}'

# Delete a DNS zone
bunny api DELETE /dnszone/12345

# Pipe body from stdin
echo '{"name":"test"}' | bunny api POST /database/v2/databases

# Show request/response details
bunny api GET /pullzone --verbose
```

| Flag     | Alias | Description       |
| -------- | ----- | ----------------- |
| `--body` | `-b`  | JSON request body |

The method is case-insensitive (`get` and `GET` both work). Paths are relative to `https://api.bunny.net` — use `/database/...` for the Database API and `/mc/...` for Magic Containers.

### `bunny completion`

Generate a shell completion script. Add the output to your shell profile to enable tab completion:

```bash
bunny completion >> ~/.zshrc # zsh; use ~/.bashrc for bash
```

Fish loads completion files from its own directory:

```bash
mkdir -p ~/.config/fish/completions && bunny completion > ~/.config/fish/completions/bunny.fish
```

After `bunny login` succeeds, it prints the exact line for your shell (zsh, bash, or fish).

## Global Options

| Flag        | Alias | Description                                                  | Default   |
| ----------- | ----- | ------------------------------------------------------------ | --------- |
| `--profile` | `-p`  | Configuration profile to use                                 | `default` |
| `--verbose` | `-v`  | Enable verbose output                                        | `false`   |
| `--output`  | `-o`  | Output format: `text`, `json`, `table`, `csv`, or `markdown` | `text`    |
| `--api-key` |       | API key (takes priority over profile and environment)        |           |
| `--version` | `-V`  | Show version (a bare `bunny -v` works too)                   |           |
| `--help`    |       | Show help                                                    |           |

### Output Formats

| Format     | Description                                                  |
| ---------- | ------------------------------------------------------------ |
| `text`     | Human-friendly borderless tables with bold headers (default) |
| `json`     | Structured JSON for scripting and piping                     |
| `table`    | Bordered ASCII table                                         |
| `csv`      | Comma-separated values with proper escaping                  |
| `markdown` | GitHub-flavored pipe tables                                  |

## Environment Variables

| Variable                 | Description                                                     |
| ------------------------ | --------------------------------------------------------------- |
| `BUNNYNET_API_KEY`       | API key (overrides profile-based key)                           |
| `BUNNYNET_API_URL`       | API base URL (default: `https://api.bunny.net`)                 |
| `BUNNYNET_DASHBOARD_URL` | Dashboard URL for auth flow (default: `https://dash.bunny.net`) |
| `NO_COLOR`               | Disable colored output ([no-color.org](https://no-color.org))   |

## License

[MIT](./LICENSE)

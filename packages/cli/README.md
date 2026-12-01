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
bunny storage zones create my-zone --region NY --replication LA,SG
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

When `--repo` / `--template-repo` is given without `--type`, the script type defaults to `standalone`.

After creating the script on bunny.net, the interactive wizard also asks for an optional custom domain — the same DNS + HTTPS flow as `bunny scripts create` and `bunny scripts domains add`, including the offer to wire up the DNS record for you (after confirmation) when the domain is on Bunny DNS.

With `--github-actions`, git is initialized automatically, the template's `.github/` workflow is kept, and after creating the script you'll be shown the `SCRIPT_ID` to add as a GitHub repo secret. With `--no-github-actions`, the `.github/` directory is removed and git init is prompted (or skipped via `--skip-git`).

The `.changeset/` directory is always removed from the template — bunny scripts don't use it.

#### `bunny scripts create`

Create a new Edge Script on bunny.net (without scaffolding a project). Use this when you have an existing project — for example, you ran `bunny scripts init` without `--deploy` — and need a remote script before running `bunny scripts deploy`.

```bash
# Create using current directory name + link .bunny/script.json
bunny scripts create

# Explicit name and type
bunny scripts create my-script --type middleware

# Skip pull zone creation and directory linking
bunny scripts create my-script --no-pull-zone --no-link

# Create and attach a custom domain
bunny scripts create my-script --domain shop.example.com
```

| Flag               | Description                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `--type`           | Script type: `standalone` or `middleware` (defaults to manifest, prompts if interactive) |
| `--pull-zone`      | Create a linked pull zone (default: true). Use `--no-pull-zone` to skip.                 |
| `--pull-zone-name` | Name for the linked pull zone                                                            |
| `--link`           | Link this directory to the new script (default: true). Use `--no-link` to skip.          |
| `--domain`         | Add a custom domain to the new script's pull zone (prompted when interactive)            |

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
```

| Flag             | Description                    |
| ---------------- | ------------------------------ |
| `--skip-publish` | Upload code without publishing |

After publishing, the live URL and any custom domains are printed.

> **Note:** `bunny scripts deploy` works regardless of how the script was created or whether GitHub Actions is configured. The last deployment always wins — whether triggered by a GitHub Action or a manual CLI deploy.

#### `bunny scripts link`

Link the current directory to a remote Edge Script. Creates a `.bunny/script.json` manifest file.

```bash
# Interactive — select from list
bunny scripts link

# Non-interactive
bunny scripts link --id <script-id>
```

#### `bunny scripts list`

List all Edge Scripts.

```bash
bunny scripts list
bunny scripts ls
bunny scripts list --output json
```

#### `bunny scripts show`

Show details for an Edge Script. Uses the linked script from `.bunny/script.json` if no ID is provided. Output includes the script's hostnames (system and custom) with their SSL status.

```bash
bunny scripts show <script-id>
bunny scripts show
```

#### `bunny scripts stats`

Show usage statistics for an Edge Script — request, CPU, and cost totals over the period, plus a per-bucket requests-served bar chart in text mode (buckets are labelled with friendly UTC dates, e.g. `May 19, 2026`, or date + time with `--hourly`). Defaults to the last 30 days.

When no ID is given, the command resolves the linked script from `.bunny/script.json`. If there is no link either, it prompts you to pick a script and offers to link the directory for next time. In `--output json` mode the picker is skipped and the command errors instead — pass an ID or run `bunny scripts link` in CI.

```bash
bunny scripts stats
bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
bunny scripts stats 12345 --hourly
bunny scripts stats 12345 --output json

# Pick interactively without being asked to link (e.g. one-off checks)
bunny scripts stats --no-link
```

| Flag       | Description                                                                        |
| ---------- | ---------------------------------------------------------------------------------- |
| `--from`   | Start date (YYYY-MM-DD); defaults to 30 days ago                                   |
| `--to`     | End date (YYYY-MM-DD); defaults to today                                           |
| `--hourly` | Group statistics by hour instead of by day                                         |
| `--link`   | After an interactive pick, link the directory (use `--no-link` to skip the prompt) |

#### `bunny scripts delete`

Delete an Edge Script. Uses the linked script if no ID is provided. Requires double confirmation (or `--force` to skip).

```bash
bunny scripts delete <script-id>
bunny scripts delete
bunny scripts delete <script-id> --force
```

| Flag      | Description               |
| --------- | ------------------------- |
| `--force` | Skip confirmation prompts |

#### `bunny scripts deployments`

Manage Edge Script deployments.

##### `bunny scripts deployments list`

List deployments for an Edge Script. Uses the linked script if no ID is provided.

```bash
bunny scripts deployments list
bunny scripts deployments ls
bunny scripts deployments list <script-id>
bunny scripts deployments list --output json
```

##### `bunny scripts deployments publish`

Publish (roll back to) a past deployment by its release ID, as shown in `deployments list`. `bunny scripts deploy` already uploads and publishes in one step; use this to re-publish an earlier release without touching the current code. Uses the linked script if no ID is provided.

```bash
bunny scripts deployments publish <release-id>
bunny scripts deployments publish <release-id> <script-id>
bunny scripts deployments publish <release-id> --force
```

| Flag      | Description                  |
| --------- | ---------------------------- |
| `--force` | Skip the confirmation prompt |

#### `bunny scripts env`

Manage environment variables and secrets for an Edge Script. All subcommands default to the linked script; pass `--id <script-id>` to target another.

##### `bunny scripts env list`

List environment variables and secrets.

```bash
bunny scripts env list
bunny scripts env ls
bunny scripts env list --output json
```

##### `bunny scripts env set`

Set an environment variable or secret. Runs interactively when arguments are omitted. The variable name is uppercased. Whenever the value is prompted for, the command also asks whether it is a secret, defaulting to yes for names that look like credentials.

```bash
bunny scripts env set MY_VAR value
bunny scripts env set            # interactive
bunny scripts env set API_KEY   # prompts for the value, and whether it is a secret
bunny scripts env set API_KEY secret-value --secret
bunny scripts env set --from-file .env   # same as `scripts env push .env`
```

| Flag          | Description                                          |
| ------------- | ---------------------------------------------------- |
| `--secret`    | Store as an encrypted secret                         |
| `--from-file` | Push a `.env` file to the script, as `env push` does |
| `--id`        | Edge Script ID (uses linked if omitted)              |

##### `bunny scripts env remove`

Remove an environment variable or secret. Shows an interactive picker when no name is given; prompts for confirmation unless `--force`.

```bash
bunny scripts env remove MY_VAR
bunny scripts env rm MY_VAR -f
```

##### `bunny scripts env pull`

Pull environment variables to a local `.env` file.

```bash
bunny scripts env pull
bunny scripts env pull <script-id>
bunny scripts env pull --force
```

| Flag      | Description                                    |
| --------- | ---------------------------------------------- |
| `--force` | Overwrite an existing `.env` without prompting |

##### `bunny scripts env push`

Push a local `.env` file to an Edge Script. Reads the nearest `.env` unless a path is given, then asks which variables to push and which of them are secrets. Without a terminal, `--all` is required rather than assumed, so a pipeline never uploads a whole `.env` by accident. The secret choice is pre-selected from the variable name (`TOKEN`, `SECRET`, `PASSWORD`, `_KEY`, and friends), so a credential is not stored as a readable variable by accident. `--secrets` and `--plain` override that guess, and a name they don't match in the file is an error rather than a silent fall back to the guess.

A quoted value may span lines, so a PEM key or a service-account blob pushes whole; an unclosed quote is an error, since the alternative is pushing a truncated credential under a success message. Inline `#` comments are stripped from unquoted values.

Names already held by the opposite type are skipped rather than failing the push: the API cannot convert a variable into a secret, so remove it first. A write the API rejects is reported per variable and exits non-zero, so a half-pushed env can't pass unnoticed.

```bash
bunny scripts env push                                # pick from the nearest .env
bunny scripts env push .env.production --all          # push a whole file, no prompts
bunny scripts env push --all --secrets DB_TOKEN,API_KEY
bunny scripts env push --all --plain PUBLIC_URL
```

| Flag        | Description                                                    |
| ----------- | -------------------------------------------------------------- |
| `--all`     | Push every variable in the file without prompting              |
| `--secrets` | Names to store as encrypted secrets, overriding the name guess |
| `--plain`   | Names to store as plain variables, overriding the name guess   |
| `--id`      | Edge Script ID (uses linked if omitted)                        |

#### `bunny scripts domains`

Manage custom domains for an Edge Script. A script's domains live on its linked pull zone, so these commands operate on that pull zone. All subcommands default to the linked script; pass a trailing `[id]` positional (or the equivalent `--id <script-id>` flag) to target another, and `--pull-zone <id>` when a script has more than one linked pull zone. (`bunny scripts hostnames` is kept as a hidden alias.)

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

# Target a script other than the linked one
bunny scripts domains add shop.example.com 12345
```

| Flag             | Description                                                             |
| ---------------- | ----------------------------------------------------------------------- |
| `--ssl`          | Issue a free SSL certificate now and force HTTPS (requires DNS pointed) |
| `--wait`         | Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL   |
| `--no-force-ssl` | When issuing SSL, keep serving HTTP instead of redirecting to HTTPS     |
| `[id]` / `--id`  | Edge Script ID (uses linked script if omitted)                          |
| `--pull-zone`    | Pull zone ID (required if the script has multiple linked zones)         |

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

##### `bunny scripts domains remove`

Remove a custom domain. System hostnames controlled by bunny.net cannot be removed.

```bash
bunny scripts domains remove shop.example.com
bunny scripts domains remove shop.example.com --force
```

#### `bunny scripts docs`

Open the Edge Scripts documentation in your browser.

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

Manage bunny.net Stream through four resource groups: **`bunny stream libraries`** (the library itself: create, list, inspect, update, delete, plus its **`player`** and **`security`** settings; aliases `library`, `lib`), **`bunny stream videos`** (the videos inside one library, their **`captions`** files, and the paid `encode`, `transcribe`, and `smart`; alias `video`), **`bunny stream collections`** (groups of videos within a library; alias `collection`), and **`bunny stream live`** (live streams: create, broadcast, go live, monitor, end; closed preview, see [below](#bunny-stream-live)). **`bunny stream link`** and **`unlink`** mirror `libraries link` and `unlink`, and **`bunny stream regions`** lists the region codes a library can replicate to. Library management uses the account API key on the core API; each library also carries its own Stream API key for the video-level API, which the CLI never prints unless you ask for it with `credentials`. Video commands use that per-library key, resolved automatically from the library, so there is nothing extra to configure. **`bunny stream import`** moves an existing video library in from another platform; see [below](#bunny-stream-import).

`libraries` commands take the library as an optional positional (name or numeric ID); every other stream command takes it as the `--lib`/`--library` flag, since their positional is the video GUID, the collection ID, or a local file path. When the library is omitted it resolves from the directory's linked library (`bunny stream link`, stored in `.bunny/stream.json`), then an interactive picker, which offers to link the directory to the picked library (destructive commands never offer it). Non-interactive runs (`--output json`, no TTY, or `--force`) error with a hint instead of prompting: pass a library or link the directory. A `videos`, `collections`, or `videos captions` command with no ID behaves the same way, offering a picker interactively and erroring otherwise. `videos upload [file]` and `videos captions add [file] [video] [lang]` offer the matching files in the working directory (or a typed path) when the file is omitted, and `videos fetch [url]` asks for the URL. `videos captions add` then asks for the language code, and `videos captions remove [video] [lang]` offers the video's caption languages to pick from; unattended runs need the video and the language.

In a terminal, `libraries create` asks two things before creating, in the dashboard's order: the replication regions, then **library features**, as two offers that both default to no:

- **Premium encoding** (paid): it lists the two plans (1080p at $0.05/min, 4K at $0.15/min; one or the other) and every output codec with its code and tier (`x264` H.264 free; `av1`, `hevc`, `vp9` premium), then asks whether to upgrade. Premium encoding is billed per minute of encoded video, **per output codec**, at the rate of the highest resolution in the library's ladder: $0.15 for 1440p-2160p, $0.05 for 720p-1080p, $0.025 for 240p-480p. So H.264 + AV1 on the 1080p plan costs $0.10/min, and narrowing the ladder with `--resolutions` changes the rate; the warnings after `create` and `update` use the actual top resolution. On yes it asks which codecs to enable, with H.264 on by default, then shows the total for those codecs and asks to confirm it; declining keeps free encoding. A plan sends what the dashboard sends: `EncodingTier` 1, the plan's resolutions, the codecs, and `AllowEarlyPlay`, which turns on instant playback and exposes the original files.
- **Transcribing** (paid, $0.10/min per language, the detected spoken language included): it lists every supported language with its ISO 639-1 code (from the live list, or the [documented list](https://bunny.net/docs/stream/transcribing#supported-languages-and-iso-639-1-language-codes) when it can't be fetched), then asks whether to enable it. On yes it asks for the target languages (type a name or code to filter) and which smart-generate fields to create from the transcript, included with transcribing.

Once the library is created, the CLI prints what each paid feature will be billed. Pressing Enter through both offers keeps free encoding with transcribing off. Any encoding or transcribing flag (`--encoding-plan`, `--encoding-tier`, `--codecs`, `--transcribing`, ...) answers the features step instead of asking, and `--no-features` skips it. `bunny stream import` asks the same two steps when it creates a new library for the import.

After creating a library, `libraries create` offers to link the directory, to save `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY` and `BUNNY_STREAM_CDN_HOSTNAME` to `.env` (the names the [Stream examples](https://github.com/BunnyWay/examples/tree/main/stream) read), and to add videos straight away by importing from another platform or uploading a file. `--link`/`--no-link` and `--save-env`/`--no-save-env` answer the first two without prompting, and `--no-add-videos` skips the third; non-interactive runs skip anything not set by a flag.

There is deliberately no `videos create`: a video is added either by uploading a local file with `videos upload`, or by handing bunny.net a URL to download with `videos fetch`.

```bash
# Libraries
bunny stream libraries list                          # ID, name, videos, storage, traffic, replication regions
bunny stream libraries create my-library             # interactive: prompts for the name when omitted
bunny stream libraries create my-library             # stored in DE (the fixed main region); in a terminal, asks whether to replicate (SG, LA, NY preselected)
bunny stream libraries create my-library --replication-regions NY,SG   # DE + NY, SG without asking; pass DE alone for no replication
bunny stream libraries create my-library --encoding-plan 4k --codecs x264,av1   # 4K premium plan ($0.15/min) with AV1; skips the features step
bunny stream libraries create my-library --encoding-tier premium --codecs x264,vp9   # premium encoding with extra codecs
bunny stream libraries create my-library --no-features   # skip the library features step: free encoding, no transcribing
bunny stream libraries create my-library --link --save-env   # link this directory and write BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY and BUNNY_STREAM_CDN_HOSTNAME to .env
bunny stream libraries show my-library               # details; API keys are never printed here, in any output format
bunny stream libraries show my-library --show-secret   # webhook and VAST URLs in full (their query string and userinfo are redacted by default)
bunny stream libraries update my-library             # interactive: edit name, resolutions, transcribing
bunny stream libraries update my-library --resolutions 720p,1080p      # set just the enabled resolutions
bunny stream libraries update my-library --transcribing --transcribing-languages en,de
bunny stream libraries update my-library --keep-original --mp4-fallback --content-tagging   # encoding settings
bunny stream libraries update my-library --add-replication-regions SYD   # add-only: regions can't be removed later
bunny stream libraries credentials my-library        # library ID + API key, masked by default
bunny stream libraries credentials my-library --show-secret --read-only   # reveal the read-only key
bunny stream libraries credentials my-library --rotate   # reset the API key (confirms first), then show the new one
bunny stream libraries credentials my-library --save-env   # write BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY and BUNNY_STREAM_CDN_HOSTNAME to .env
bunny stream regions                               # region codes: DE is the fixed main region, SG, LA, NY the suggested replicas

# Player and security settings (per library)
bunny stream libraries player show my-library
bunny stream libraries player update my-library --color "#FF7755" --speeds 0.5,1.0,1.15,2.0 --heatmap
bunny stream libraries player update my-library --no-controls   # every player control off
bunny stream libraries player reset my-library       # back to the dashboard defaults; confirms first
bunny stream libraries security show my-library      # domains, tokens, direct play, DRM; token key masked
bunny stream libraries security update my-library --embed-token --block-direct-access --allow-referrer example.com
bunny stream libraries security update my-library --drm-basic   # MediaCage Basic DRM
bunny stream libraries security show my-library --rotate   # reset the token key (confirms first); signed URLs stop working
bunny stream libraries player update my-library --vast-url https://ads.example.com/vast.xml   # VAST video ads ("none" turns them off)
bunny stream libraries update my-library --webhook-url https://example.com/hooks/stream   # status webhooks ("none" removes it)
bunny stream libraries watermark set my-library --file logo.png --left 85 --top 5 --width 10   # burned into new uploads
bunny stream libraries watermark show my-library
bunny stream libraries watermark remove my-library   # confirms first; existing videos keep theirs
bunny stream libraries geo-blocking update my-library --block CN,RU   # also --unblock, --set, --allow-only GB,IE, --clear
bunny stream libraries geo-blocking show my-library
bunny stream libraries geo-blocking countries        # the 249 supported countries and codes
bunny stream libraries geo-blocking update my-library --allow-only --preset eea-uk   # deliver only inside the EEA and the UK
bunny stream libraries geo-blocking presets          # continents, EU/EEA/EEA+UK and regional presets, with their countries
bunny stream libraries usage my-library --from 2026-11-01   # billable encoding, transcribing, DRM and live usage, with estimates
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
bunny stream videos storage 1a2b3c4d-...            # bytes per rendition, original, MP4 fallback, thumbnails, previews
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

| Flag                                                                                                      | Commands                                             | Description                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name`                                                                                                  | `update`                                             | New library name (`create` takes the name as its positional)                                                                                                           |
| `--replication-regions`                                                                                   | `create`                                             | Replicas besides DE; omitted asks in a terminal, none otherwise; can't be removed later                                                                                |
| `--add-replication-regions`                                                                               | `update`                                             | Add regions later; add-only, since regions can't be removed                                                                                                            |
| `--mp4-fallback`, `--early-play`, `--keep-original`, `--multi-audio` (and `--no-` forms)                  | `create`, `update`                                   | Encoding settings; `--early-play` needs originals and exposes them                                                                                                     |
| `--content-tagging` / `--no-content-tagging`                                                              | `update`                                             | Machine-learning content tagging (not accepted at create time)                                                                                                         |
| `--webhook-url`                                                                                           | `update`                                             | URL that receives status webhooks for the library's videos and live streams; `none` removes it                                                                         |
| `--player-version` (`1` \| `2`)                                                                           | `create`                                             | Player to start with: 1 = legacy, 2 = current                                                                                                                          |
| `--encoding-tier` (`free` \| `premium`)                                                                   | `create`, `update`                                   | Encoding tier; premium adds JIT encoding and extra codecs                                                                                                              |
| `--encoding-plan` (`1080p` \| `4k`)                                                                       | `create`, `update`                                   | Premium plan: premium tier, resolutions up to 1080p ($0.05/min) or 2160p ($0.15/min), and Early-Play, as the dashboard does; `--resolutions` and `--no-early-play` win |
| `--features` / `--no-features`                                                                            | `create`                                             | Ask for library features (premium encoding, transcribing) after the regions; on in a terminal unless an encoding flag is set                                           |
| `--jit` / `--no-jit`                                                                                      | `create`, `update`                                   | Just-in-time encoding                                                                                                                                                  |
| `--codecs`                                                                                                | `create`, `update`                                   | Output codecs, comma-separated: `x264`, `vp9`, `hevc`, `av1` (all but `x264` need premium)                                                                             |
| `--resolutions`                                                                                           | `create`, `update`                                   | Enabled resolutions, comma-separated: `240p` through `2160p`                                                                                                           |
| `--transcribing` / `--no-transcribing`                                                                    | `create`, `update`                                   | Automatic audio transcribing (billed per use)                                                                                                                          |
| `--transcribing-languages`                                                                                | `create`, `update`                                   | Output caption languages, comma-separated (e.g. `en,de`); checked against the live language list                                                                       |
| `--transcribing-title`, `--transcribing-description`, `--transcribing-chapters`, `--transcribing-moments` | `create`, `update`                                   | Generate each field from the transcript                                                                                                                                |
| `--read-only`, `--show-secret`                                                                            | `credentials`                                        | Use the read-only key; reveal the key (masked by default)                                                                                                              |
| `--show-secret`                                                                                           | `show`, `player show`                                | Show the webhook and VAST URLs in full (their query string and userinfo are redacted by default)                                                                       |
| `--rotate`                                                                                                | `credentials`                                        | Reset the key (or the read-only key with `--read-only`), then show the new one                                                                                         |
| `--save-env` / `--no-save-env`                                                                            | `create`, `credentials`                              | Save `BUNNY_STREAM_LIBRARY_ID`, the shown API key and `BUNNY_STREAM_CDN_HOSTNAME` to `.env` without asking, or skip the offer                                          |
| `--no-add-videos`                                                                                         | `create`                                             | Skip the offer to import or upload videos                                                                                                                              |
| `--force`, `-f`                                                                                           | `update`, `unlink`, `delete`, `credentials --rotate` | Skip the prompts (required when there is no TTY to answer them)                                                                                                        |

Player flags (`bunny stream libraries player update`):

| Flag                                                                               | Description                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `--language`                                                                       | Player UI language (ISO 639-1), checked against the live language list                                     |
| `--font`, `--color`                                                                | Font family and primary control colour (hex)                                                               |
| `--caption-color`, `--caption-background`, `--caption-size`                        | Captions appearance                                                                                        |
| `--controls`                                                                       | Controls to show, comma-separated; alone it restores the defaults; `--no-controls` turns every control off |
| `--speeds`                                                                         | Playback speeds, comma-separated: presets 0.25–4 or custom values like 1.15                                |
| `--custom-html`                                                                    | File with custom HTML/CSS for the player head                                                              |
| `--vast-url`                                                                       | VAST ad tag URL for video ads in the player; `none` turns ads off                                          |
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

**Watermark** (`libraries watermark show | set | remove`): `set --file <image>` uploads the image, and `--left`, `--top`, `--width`, `--height` place it as whole percentages (0-100) of the frame; positioning alone needs a watermark already uploaded. It is burned in while encoding, so it applies to videos uploaded afterwards; existing videos keep what they were encoded with. `remove` confirms first (`--force` skips it).

**Geo-blocking** (`libraries geo-blocking show | update | countries | presets`, alias `geo`): refuses delivery of video files, playlists and thumbnails to countries detected from the viewer's IP (VPNs and proxies can get around it). `update` takes exactly one mode: `--block` and/or `--unblock` edit the current list, `--set` replaces it, `--allow-only` blocks every other supported country, and `--clear` turns it off. `--preset` (repeatable) adds a preset's countries to the list of whichever mode you pass, or to the block list on its own, as the dashboard's presets do: continents (`africa`, `asia`, `europe`, `north-america`, `oceania`, `south-america`), data protection (`eu`, `eea`, `eea-uk`) and regions (`apac`, `anz`, `benelux`, `dach`, `latam`, `mena`, `nordics`, `uk-ireland`, `us-canada`); `presets` lists each one's countries. So `--allow-only --preset eea-uk` delivers only inside the EEA and the UK. Codes are ISO 3166-1 alpha-2 from the [supported list](https://bunny.net/docs/stream/geo-blocking#supported-countries-and-codes): `GB` for the United Kingdom (`UK` is accepted), `XK` for Kosovo; anything else is refused before any request. `countries` prints all 249 (`--output json` or `csv` for scripts). The list is stored on the library's linked Pull Zone as `BlockedCountries`, so `--allow-only` is saved as a block list of every other country, and `show` reports it as "allowing only" when that reads shorter.

**Usage** (`libraries usage`): billable usage over `--from`/`--to` (14 days by default): premium and free encoding minutes (billable minutes count each codec and are weighted by resolution: x0.5 below 720p, x1 up to 1080p, x3 above), transcribing minutes, DRM licenses issued and live encoding minutes, with cost estimates for premium encoding (billable minutes x $0.05) and transcribing ($0.10 per minute). Sections the API can't return right now are listed as unavailable rather than failing the command. Estimates only; the invoice is authoritative.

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

#### `bunny stream live`

> **Closed preview**: Stream Live works on video libraries created during the preview, and its API, limits and pricing may change before general availability. See the [Stream Live docs](https://bunny.net/docs/stream/live).

Create a live stream, point an encoder (OBS, vMix, FFmpeg, hardware) at it, go live, watch its health, and end it, optionally saving the recording as a video. Every command takes `--lib`/`--library` and the live stream ID as an optional positional; without an ID, a terminal offers a picker (filtered to the streams the command applies to, such as only running ones for `stop`), and unattended runs error with a hint.

```bash
# Create, then connect the encoder
bunny stream live create "Launch keynote"            # interactive: prompts for the title and the type when omitted
bunny stream live create "Launch keynote" --record --dvr 1h --start +30m --countdown   # recorded, 1-hour DVR, scheduled with a countdown
bunny stream live create "24/7 radio" --type channel --auto-start   # a 24/7 channel that goes live whenever the encoder connects
bunny stream live create "Simulcast" --restream rtmps://a.rtmp.youtube.com/live2/<key>   # also forward it to another platform
bunny stream live ingest 0f4e5d6c-...                # RTMPS, RTMP and SRT servers; stream key masked
bunny stream live ingest 0f4e5d6c-... --show-secret  # reveal the key to paste into the encoder
bunny stream live ingest --auto-create --show-secret # library ingest: publishing creates and starts a new stream

# Check before going live, then go live
bunny stream live status 0f4e5d6c-... --watch        # encoder connections, bitrate, duration; refreshes until Ctrl-C
bunny stream live preview 0f4e5d6c-...               # signed playlist to watch privately before going public
bunny stream live preview 0f4e5d6c-... --sign --expires 2h   # sign the preview token yourself with the stream key
bunny stream live start 0f4e5d6c-...                 # take it public; asks first if no encoder is publishing yet

# While live, and after
bunny stream live update 0f4e5d6c-... --end +1h      # stop it automatically in an hour
bunny stream live bitrate 0f4e5d6c-... --since 15m   # ingest bitrate history, primary and backup
bunny stream live stop 0f4e5d6c-...                  # end it; the recording, if on, becomes a video. Can't be undone
bunny stream live list                               # ID, title, status, type, schedule, duration
bunny stream live show 0f4e5d6c-...                  # settings, playback URL, restream targets, and any issues it ran into
bunny stream live stats --from 2026-11-01            # live encoding minutes by encoder, stream, codec and resolution
bunny stream live thumbnail 0f4e5d6c-... --file ./poster.jpg
bunny stream live rotate-key 0f4e5d6c-...            # new stream key; connected encoders are disconnected
bunny stream live delete 0f4e5d6c-...                # confirms first; --force skips it
```

A stream starts in **Created** (or **Scheduled**). When an encoder connects it enters **Preview**: only you can see it (`live preview`) and nothing is recorded. `live start` takes it **Live**, overriding any scheduled start; with `--auto-start`, connecting the encoder does that instead. `live stop` ends it for good, disconnecting the encoder and, for a recorded event, saving everything after the start as a video. Playback is ready 15-20 seconds after the encoder connects and after the start.

An **event** (the default `--type`) runs at most 12 hours and ends 30 minutes after its encoder disconnects; it can be recorded with `--record`. A **channel** runs 24/7 with no time limit, survives disconnects (reconnect with the same key), and is never recorded, so `--type channel --record` is refused before any request. Settings you leave out on `create` use the library's live defaults.

**Private preview links** are token-protected, so a leaked link stops working when it expires. `live preview` offers two ways to get one, and both print a player URL (`https://player.mediadelivery.net/embed/{libraryId}/{streamId}?…`, or `/play/…` for a standalone page):

- **Option 1, from the API (default, recommended):** requests access with the library key. The player query carries `previewToken` and `previewExpires`, plus the view `token` and `expires` when the library requires embed tokens, and the HLS playlist comes back CDN-signed when the library uses CDN token authentication. Access lasts 10 hours.
- **Option 2, `--sign`:** signs the token locally with the stream key (HMAC-SHA256 over `/live/{streamId}/preview/{expires}`, base64url, prefixed `HS256-`), valid for `--expires` (default `1h`, at most `10h5m`). Rotating the stream key invalidates every token signed this way. It adds no view token, so on a library that requires embed tokens the CLI warns that you must add `token` and `expires` yourself. It returns no raw playlist, which would also need a CDN token; use the player URL. Auto-created streams, and API keys without Update permission, have no stream key to sign with.

Either way the stream must be Created, Scheduled or in Preview, and the link stops working when the stream goes public: the player then switches to the public playlist. An invalid or expired token is ignored rather than rejected, so the viewer simply sees the public, not-yet-live view; referrer and view-token checks still apply, and preview pages are never cached for other viewers.

The stream key is a publishing credential, so `create`, `ingest` and `rotate-key` mask it, including inside SRT URLs, which carry it, unless you pass `--show-secret`, in every output format. For RTMP and RTMPS, the encoder takes the server and the stream key as two fields; SRT takes the whole URL. `live show` and `live list` never include the key, and report restream destinations without theirs. The encoder must send H.264 (8-bit 4:2:0) with stereo AAC at 48 kHz, at constant bitrate with a 2-second keyframe interval; `create` and `ingest` print those settings.

| Flag                                                  | Commands                                | Description                                                                                                       |
| ----------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `--type` (`event` \| `channel`)                       | `create`, `update`                      | Event (up to 12 h, can be recorded) or 24/7 channel; on `update`, only before the start with no encoder connected |
| `--record` / `--no-record`                            | `create`, `update`                      | Save the stream as a video when it stops (events only)                                                            |
| `--auto-start` / `--no-auto-start`                    | `create`, `update`                      | Go live as soon as an encoder connects, skipping preview                                                          |
| `--dvr`                                               | `create`, `update`                      | DVR (rewind) window, e.g. `30m` or `2h`, up to `12h`; `0` turns it off                                            |
| `--start`, `--end`                                    | `create`, `update`                      | Scheduled start and end (the end stops the stream): ISO 8601 UTC or `+30m` from now; `none` removes on `update`   |
| `--countdown` / `--no-countdown`                      | `create`, `update`                      | Countdown in the player before a scheduled start                                                                  |
| `--trailer`                                           | `create`, `update`                      | Video GUID to loop before the stream starts; `none` removes on `update`                                           |
| `--restream`                                          | `create`, `update`                      | Forward to another platform: its RTMP(S) URL ending in the stream key; repeatable, up to 4; `none` removes all    |
| `--description`, `--collection`                       | `create`, `update`                      | Description and collection ID; `none` removes on `update`                                                         |
| `--title`                                             | `update`                                | New title (`create` takes it as its positional)                                                                   |
| `--show-secret`                                       | `create`, `ingest`, `rotate-key`        | Print the stream key in full                                                                                      |
| `--sign`, `--expires`                                 | `preview`                               | Option 2: sign the preview token with the stream key, valid for `--expires` (default `1h`, max `10h5m`)           |
| `--auto-create`                                       | `ingest`                                | The library's auto-create ingest instead of one stream's                                                          |
| `--watch`, `-w`, `--interval`                         | `status`                                | Refresh until Ctrl-C or the stream ends (not with `--output json`)                                                |
| `--search`, `--collection`, `--sort`                  | `list`                                  | Filter by title or ID and by collection; order by `date`, `title`, `status`, `started`, `ended` or `planned`      |
| `--since`, `--from`, `--to`, `--limit`                | `bitrate`                               | Time range, and how many recent samples to list                                                                   |
| `--from`, `--to`, `--hourly`, `--stream`              | `stats`                                 | Range (14 days by default), hourly buckets, and up to 50 stream IDs                                               |
| `--file`, `--url`, `--remove`, `--no-restore-default` | `thumbnail`                             | Image to upload or download, or remove the custom one                                                             |
| `--force`, `-f`                                       | `start`, `stop`, `rotate-key`, `delete` | Skip the prompts (required unattended); on `start`, start even with no encoder publishing                         |

While a stream is live, only `--title`, `--description` and `--end` can change. During the closed preview an account can run 3 live streams at once; live encoding is free, and the proposed pricing is per minute by the highest output resolution, with primary and backup encoders billed separately.

#### `bunny stream import`

Move an existing video library into Stream from **Vimeo**, **AWS S3**, **Wistia**, **Mux**, **Cloudflare Stream**, **JW Player**, or **Brightcove**. bunny.net fetches every file straight from the source over a URL, so nothing passes through your machine: the command hands each video to Bunny, tags it, and returns as soon as they are all queued. Encoding then happens on Bunny's side; `bunny stream import status` shows how far it has got, and `--wait` keeps the command running until every video is encoded. The destination library is the `--library` flag (alias `--lib`), a library name or ID; omitted, it resolves from the directory's linked library (`.bunny/stream.json`), then an interactive picker, which first asks whether to import into a new or an existing library (a new one prompts for its name, replication regions and library features, as `libraries create` does) and offers to link the directory to the library you pick (neither on `--dry-run`; `--resume` never creates one). The features step has its own flags on `import`: `--encoding-plan 1080p|4k` with `--codecs`, `--transcribing-languages` with the `--transcribing-title`, `--transcribing-description`, `--transcribing-chapters` and `--transcribing-moments` smart-generate flags, and `--no-features` to skip it. Any of them answers that step and goes straight to creating a new library; they are refused alongside `--library`, a linked directory, `--dry-run` or `--resume`, which use an existing library, rather than silently dropped.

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

| Flag                                                                                                      | Description                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--library`, `--lib`                                                                                      | Destination video library name or ID (defaults to the linked library)                                                          |
| `--source`, `-s`                                                                                          | Source platform: `vimeo`, `s3`, `wistia`, `mux`, `cloudflare`, `jwplayer`, `brightcove`                                        |
| `--folder`                                                                                                | Import one source folder only (Vimeo, S3, Wistia, Brightcove)                                                                  |
| `--dry-run`                                                                                               | Print the plan without importing                                                                                               |
| `--resume`                                                                                                | Continue the saved import for this source and library                                                                          |
| `--wait`                                                                                                  | Stay until Bunny has encoded every video, with live progress; the default returns once they are queued                         |
| `--force`, `-f`                                                                                           | Skip the confirmation prompt (required when there is no TTY)                                                                   |
| `--concurrency`, `-c`                                                                                     | Videos imported in parallel, 1 to 20 (default 3; 2 for a large Vimeo import)                                                   |
| `--delay`                                                                                                 | Seconds between starting two videos, 0 to 600 (default 0; 10 for a large Vimeo import), to slow the import down                |
| `--bucket`, `--prefix`, `--url-ttl`                                                                       | S3 overrides for the bucket, key prefix, and pre-signed URL lifetime in seconds (3600 to 604800)                               |
| `--include-ts`                                                                                            | S3: import `.ts` files too; off by default because HLS buckets hold thousands of `.ts` segments                                |
| `--clean-failed`                                                                                          | Delete a video's failed Bunny copies before importing it again, and retry videos Bunny rejected or that failed 3 times         |
| `--retry-stalled`                                                                                         | Delete and import again videos stuck at zero bytes on Bunny past the 30 minute stall threshold                                 |
| `--request-timeout`                                                                                       | Seconds before one HTTP request gives up, 1 to 3600 (default 30; 120 for a large Vimeo import)                                 |
| `--video-timeout`                                                                                         | Seconds before one video's hand-off to Bunny, or its encode wait with `--wait`, gives up, 60 to 86400 (default 5400)           |
| `--processing-timeout`                                                                                    | With `--wait`, seconds to wait for Bunny to encode one video, 60 to 86400 (default 3600); raises `--video-timeout` when larger |
| `--encoding-plan`, `--codecs`                                                                             | New library: premium encoding plan (`1080p` or `4k`, billed per codec) and its output codecs (default `x264`)                  |
| `--transcribing-languages`                                                                                | New library: turn on transcribing to these ISO 639-1 codes, comma-separated                                                    |
| `--transcribing-title`, `--transcribing-description`, `--transcribing-chapters`, `--transcribing-moments` | New library, with transcribing: smart generate fields                                                                          |
| `--no-features`                                                                                           | New library: skip the features step (free encoding, transcribing off)                                                          |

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

<div align="center">
  <a href="https://bunny.net">
    <img src="https://raw.githubusercontent.com/BunnyWay/.github/main/profile/assets/cover.png" alt="bunny.net" width="100%" />
  </a>

  <p>
    <a href="https://bunny.net/docs/cli">Docs</a> ·
    <a href="https://bunny.net/docs/api-reference">API Reference</a> ·
    <a href="https://github.com/BunnyWay/cli/blob/main/packages/cli/CHANGELOG.md">Changelog</a> ·
    <a href="https://discord.gg/bunnynet">Discord</a> ·
    <a href="https://github.com/BunnyWay/cli/issues">Issues</a> ·
    <a href="mailto:support@bunny.net">Support</a>
  </p>
</div>

# @bunny.net/cli

Command-line interface for [bunny.net](https://bunny.net): manage databases, static sites, apps (Magic Containers), Edge Scripts, and more.

## Installation

```bash
# Shell installer (prebuilt binary)
curl -fsSL https://cli.bunny.net/install.sh | sh

# Or via npm
npm install -g @bunny.net/cli
```

On Alpine and other musl-based Linux, both pick a musl build, which needs `libstdc++` and `libgcc` (`apk add libstdc++ libgcc`).

## Quick Start

```bash
# Authenticate in the browser
bunny login

# Or set up a profile with an API key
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

# Overwrite an existing profile without prompting
bunny login --force

# Skip the browser (remote machines, containers, CI)
bunny login --api-key "$BUNNYNET_API_KEY"
```

#### Remote and headless machines

In SSH sessions, CI jobs, containers, and Unix hosts with no display, `bunny login` does not open a browser:

- In a terminal, it offers a masked API key prompt (keys are under Account Settings > API) or prints the login URL with the `ssh -L` callback forward.
- Without a terminal, it exits with a hint. Pass `--api-key` instead.

`--api-key` is validated before the profile is written. `--output json` prints `{ "authenticated": true, "profile": "...", "name": "..." }`. An exported `BUNNYNET_API_KEY` skips login and beats any stored profile.

### `bunny logout`

Remove a stored authentication profile.

```bash
bunny logout
bunny logout --force
```

### `bunny whoami`

Show the authenticated account's name, email, and account ID.

```bash
bunny whoami
# Logged in as Jamie Barton (jamie@bunny.net) 🐇
# Account ID: 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d
# Profile: default

bunny whoami --output json
bunny whoami --profile staging
```

### `bunny open`

Open the dashboard in your default browser: `BUNNYNET_DASHBOARD_URL` if set, otherwise `https://dash.bunny.net`.

```bash
bunny open

# Print the URL instead of opening it
bunny open --print

# Print as JSON
bunny open --print --output json
```

### `bunny docs`

Open the documentation in your default browser.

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

`profile delete` (alias `rm`) removes the profile and its stored API key. It confirms first; `--force` skips it and is required non-interactively. Deleting a missing profile is an error.

### `bunny db`

Manage databases.

Most `db` commands take an optional `<database-id>`, resolved in this order:

1. Explicit `<database-id>` argument
2. `.bunny/database.json` manifest written by `bunny db link`
3. `BUNNY_DATABASE_URL` in the nearest `.env` (searched upward), matched against your databases
4. Interactive selection prompt

`db shell` also reads `BUNNY_DATABASE_AUTH_TOKEN` from `.env`.

#### `bunny db create`

Create a database. Without flags, prompts for the name and region mode, then offers to link, create an auth token, and save credentials to `.env`.

- `--mode`: `auto` lets bunny pick, `single` takes the closest region, `manual` prompts. Not with `--primary`.
- `--replicas` requires `--primary`.
- `--template` writes `migrations/0001_<template>.sql` and applies it. Fails if migrations already exist.

Available templates: `blog`, `booking`, `course-platform`, `crm`, `ecommerce`, `feature-flags`, `forms`, `helpdesk`, `invoicing`, `saas-starter`, `video-platform`.

```bash
# Interactive
bunny db create

# Let bunny pick the regions
bunny db create --name mydb --mode auto

# Single region
bunny db create --name mydb --primary FR

# Multi-region with replicas
bunny db create --name mydb --primary FR,DE --replicas UK,NY

# Start from a schema template
bunny db create --name mydb --template blog

# Start empty
bunny db create --name mydb --template none

# Non-interactive
bunny db create --name mydb --primary FR --link --token --save-env --output json
```

| Flag               | Description                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `--name`           | Database name                                                                            |
| `--mode`           | Region selection mode: `auto`, `single`, or `manual`                                     |
| `--primary`        | Comma-separated primary region IDs (e.g. `FR` or `FR,DE`)                                |
| `--replicas`       | Comma-separated replica region IDs (e.g. `UK,NY`)                                        |
| `--storage-region` | Override auto-detected storage region                                                    |
| `--link`           | Link the directory to the new database (`--no-link` to skip)                             |
| `--token`          | Generate a full-access auth token (`--no-token` to skip)                                 |
| `--save-env`       | Save `BUNNY_DATABASE_URL` and `BUNNY_DATABASE_AUTH_TOKEN` to `.env`. Requires `--token`. |
| `--template`       | Schema template; `none` for an empty database                                            |
| `--dir`            | Directory the template's migration is written to (default: `migrations`)                 |

With `--output json`, linking, token creation, and `.env` writes happen only via flags. The JSON includes `linked`, `token`, `saved_to_env`, `template`, and `migration`.

#### `bunny db list`

List databases: ID, name, status, primary region, and size.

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

Write `{ id, name }` to `.bunny/database.json`. With no argument, prompts for a database.

```bash
# Interactive selection
bunny db link

# Direct link by ID
bunny db link <database-id>
```

#### `bunny db delete`

Permanently delete a database (alias `rm`) and remove a link pointing at it. Confirms twice unless `--force`.

```bash
bunny db delete <database-id>
bunny db delete --force
```

| Flag      | Description               |
| --------- | ------------------------- |
| `--force` | Skip confirmation prompts |

#### `bunny db regions list`

List a database's primary and replica regions.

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

Interactively toggle regions, with current ones pre-selected.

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

Print connection instructions for a database.

```bash
bunny db quickstart
bunny db quickstart <database-id> --lang typescript
```

Languages: `typescript`, `go`, `rust`, `dotnet`. Prints the `.env` values, install command, and a code snippet (TypeScript uses [`@bunny.net/database-client`](../database-client)).

#### `bunny db shell`

Open an interactive SQL shell, or run a query or SQL file and exit. Without `--token` or `BUNNY_DATABASE_AUTH_TOKEN`, the session lasts 30 minutes. History persists.

```bash
# Interactive shell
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

**Masking**: columns like `password`, `secret`, `api_key`, `auth_token`, and `ssn` show as `********`; emails are partially masked (`a••••e@example.com`).

#### `bunny db studio`

Open a local, read-only table viewer in your browser.

```bash
# Resolve the database
bunny db studio

# Specific database
bunny db studio <database-id>

# Custom port
bunny db studio --port 3000

# Don't auto-open the browser
bunny db studio --no-open

# Explicit credentials (skips API lookup)
bunny db studio --url libsql://01KCHBG8C5KSFGG0VRNFQ7EK7X-my-app.lite.bunnydb.net --token ey...
```

| Flag        | Description                                     |
| ----------- | ----------------------------------------------- |
| `--port`    | Port for the local studio server (default 4488) |
| `--url`     | Database URL (skips API lookup)                 |
| `--token`   | Auth token (skips token generation)             |
| `--no-open` | Don't automatically open the browser            |

#### `bunny db migrations create`

Create an empty, numbered migration file (alias `new`).

```bash
# Creates migrations/0001_add_users_table.sql
bunny db migrations create add_users_table

# Names are slugified
bunny db migrations create "add users table"

# Custom directory
bunny db migrations create add_index --dir db/migrations
```

| Flag    | Description                                  |
| ------- | -------------------------------------------- |
| `--dir` | Migrations directory (default: `migrations`) |

`apply` rejects a migration with no statements.

#### `bunny db migrations list`

Show migration state (aliases `ls`, `status`). Never creates the tracking table.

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

States:

| State          | Meaning                                                |
| -------------- | ------------------------------------------------------ |
| `Applied`      | On disk and recorded, checksums match                  |
| `Pending`      | On disk, not yet applied                               |
| `Modified`     | Recorded, but the file changed since it was applied    |
| `Missing`      | Recorded, but the file is no longer on disk            |
| `Out of order` | Pending, but sorts before an already-applied migration |

#### `bunny db migrations apply`

Apply pending migrations in filename order.

- Each file and its tracking row run as one atomic batch with foreign keys deferred.
- All files are parsed first; it stops at the first failure.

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

- `--dry-run` or a declined confirmation writes nothing, including the tracking table.
- Drifted history blocks the apply unless `--allow-drift`.
- No confirmation when stdin is not a terminal.
- Applied migrations are recorded in the `__bunny_migrations` table (hidden from studio and REST introspection).
- Without `--dir`, falls back to `drizzle/` when `migrations/` doesn't exist.

#### `bunny db tokens create`

Create an auth token for a database.

```bash
# Explicit database ID
bunny db tokens create <database-id>

# Auto-detect from .env BUNNY_DATABASE_URL
bunny db tokens create

# Read-only token
bunny db tokens create --read-only

# Token with expiry (duration shorthand or RFC 3339)
bunny db tokens create --expiry 30d
bunny db tokens create --expiry 2026-12-31T23:59:59Z
```

| Flag           | Description                                                              |
| -------------- | ------------------------------------------------------------------------ |
| `--read-only`  | Generate a read-only token (default: full access)                        |
| `-e, --expiry` | Token expiry: duration (`30d`, `12h`, `1w`, `1m`, `1y`) or RFC 3339 date |

#### `bunny db tokens invalidate`

Invalidate all auth tokens for a database. Confirms unless `--force`.

```bash
bunny db tokens invalidate <database-id>
bunny db tokens invalidate --force
```

### `bunny registry`

> **Experimental** internal use only

Push and inspect images on the bunny.net OCI registry (`registry.bunny.net`, or `BUNNYNET_REGISTRY_URL`). For third-party registries bunny.net pulls from, use `bunny apps registries`.

```bash
bunny registry push myapp:latest                      # push, deriving repository/tag from the image
bunny registry push myapp:dev --repository myapp --tag v1
bunny registry list                                   # list repositories (alias: ls)
bunny registry tags myapp                             # list tags for a repository
```

`push` requires Docker. Repository names are bare; the CLI adds and hides the `<account-id>/` prefix.

### `bunny dns`

Two groups: **`bunny dns record`** (aliases `records`, `rec`) and **`bunny dns zone`** (settings, DNSSEC, logging, stats, nameservers; aliases `zones`, `domain`, `domains`).

- `[domain]` takes a domain name or zone ID. The link is `.bunny/dns.json`; see [Resource resolution](#resource-resolution-and-interactivity).
- `record update`/`record remove` prompt for the record when the ID is omitted.

```bash
# List records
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

# Interactive wizard: omit the record type (or all args)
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

# Zones
bunny dns zone list
bunny dns zone create example.com
bunny dns zone create             # prompts for the domain (alias: add)
bunny dns zone show example.com
bunny dns zone delete example.com
bunny dns zone link example.com     # commands can then omit [domain]
bunny dns zone unlink

# Query statistics (default: last 30 days)
bunny dns zone stats example.com
bunny dns zone stats example.com --from 2026-05-01 --to 2026-05-31

# Nameservers to set at your registrar
bunny dns zone nameservers example.com
bunny dns zone ns example.com

# DNSSEC: enable prints the DS record to add at your registrar
bunny dns zone dnssec enable example.com
bunny dns zone dnssec disable example.com

# Query logging
bunny dns zone logging enable example.com
bunny dns zone logging enable example.com --anonymize-ip --anonymization drop
bunny dns zone logging disable example.com
```

`record add` values by type:

- `A`, `AAAA`, `CNAME`, `TXT`, `NS`: `<value>`
- `MX`: `<value> <priority>`
- `SRV`: `<priority> <weight> <port> <target>`
- `CAA`: one quoted `'<flags> <tag> "<value>"'` string
- `PullZone`, `Script`: no value; pass `--pull-zone <id>` or `--script <id>`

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

Two groups: **`bunny storage zones`** (alias `zone`) and **`bunny storage files`** (alias `file`). `zones` take an optional `[zone]`; `files` take `--zone`/`-z` (name or ID). The link is `.bunny/storage.json`; see [Resource resolution](#resource-resolution-and-interactivity).

- A storage zone holds files; a **pull zone** serves them. `zones create` offers to create both, plus a custom domain.
- Tier (`hdd` Standard, `ssd` Edge), main region, and S3 compatibility are fixed at creation. `--tier ssd` requires main region `DE`. `zones show` lists the S3 endpoint and every CDN URL.
- FTP and SFTP access are off on new zones. `zones list --ftp`/`--sftp` finds zones with them on; `zones update --no-ftp --no-sftp` turns them off.
- After creating, `create` offers to link, print connection details, and save them to `.env`.
- `.env` gets `BUNNY_STORAGE_ZONE`, `BUNNY_STORAGE_PASSWORD`, `BUNNY_STORAGE_REGION` (lowercase), and `BUNNY_STORAGE_CDN_URL` when exactly one pull zone fronts the zone. S3 connections write the `AWS_*` equivalents.

```bash
# Zones (lifecycle)
bunny storage zones list
bunny storage zones list --ftp                         # only zones with FTP access enabled
bunny storage zones create                             # interactive (alias: add)
bunny storage zones create my-zone --region DE
bunny storage zones create my-zone --region NY --replication LA
bunny storage zones create my-zone --region DE --pull-zone
bunny storage zones create my-zone --region DE --domain cdn.example.com
bunny storage zones create my-zone --tier ssd --s3
bunny storage zones create my-zone --region DE --s3 --connection s3 --save-env
bunny storage zones show my-zone
bunny storage zones update my-zone                     # interactive
bunny storage zones update my-zone --custom-404-path /404.html
bunny storage zones update my-zone --no-ftp --no-sftp  # turn off FTP and SFTP access
bunny storage zones delete my-zone                     # confirms twice (then type the zone name)

# Link the directory to a zone
bunny storage link my-zone
bunny storage unlink

# List storage regions
bunny storage regions

# Connection credentials: HTTP API, FTP, or S3
bunny storage zones credentials my-zone                # prompts for the type
bunny storage zones credentials my-zone --connection ftp --show-secret
bunny storage zones credentials my-zone --connection s3 --read-only
bunny storage zones credentials my-zone --format sdk
bunny storage zones credentials my-zone --format rclone >> ~/.config/rclone/rclone.conf
set -a; eval "$(bunny storage zones credentials my-zone --format env)"; set +a
bunny storage zones credentials my-zone --connection http --save-env

# Files (paths relative to the zone root)
bunny storage files list --zone my-zone
bunny storage files list images/                       # linked zone
bunny storage files upload ./photo.png --to images/
bunny storage files upload ./photo.png --checksum --content-type image/png
bunny storage files download images/photo.png --out ./local.png
bunny storage files remove images/photo.png
bunny storage files remove images/ --force             # recursive

# Custom domains on the zone's pull zone
bunny storage zones domains list my-zone
bunny storage zones domains add cdn.example.com my-zone
bunny storage zones domains ssl cdn.example.com my-zone
bunny storage zones domains remove cdn.example.com my-zone

# Open the storage documentation
bunny storage docs
```

A trailing slash on a `files` path means a directory.

`zones credentials` prints one connection type:

- `http`: base URL and `AccessKey` header; `--format sdk` prints a [`@bunny.net/storage-sdk`](https://github.com/BunnyWay/edge-script-sdk/tree/main/libs/bunny-storage) snippet.
- `ftp`: host, username, password (shared by FTP and SFTP); warns when the zone has them off.
- `s3` (preview; `--s3` zones only): endpoint, region, access key (zone name), secret (zone password).

- The secret is masked unless `--show-secret`; `--format` configs always include it (under `config` in JSON).
- `--format` implies its connection; a conflicting `--connection` is an error.
- `--save-env` writes into the `.env` that already holds one of the variables.

| Flag                                                                                        | Commands                                 | Description                                                                        |
| ------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| `--region`, `--replication`                                                                 | `zones create`                           | Main region; replication regions (see `storage regions`)                           |
| `--tier` (`hdd` \| `ssd`), `--s3`                                                           | `zones create`                           | Storage tier and S3 access (create-time only)                                      |
| `--ftp`, `--sftp`                                                                           | `zones list`, `zones update`             | Filter the list by FTP or SFTP access; on `zones update`, turn it on or off        |
| `--link`, `--connection` (`http` \| `ftp` \| `s3`), `--format`, `--save-env`                | `zones create`                           | Link; print connection details or a client config; save to `.env`                  |
| `--pull-zone`, `--pull-zone-name`, `--domain`                                               | `zones create`                           | Also create a pull zone, and optionally a custom domain                            |
| `--custom-404-path`, `--rewrite-404-to-200`, `--replication`                                | `zones update`                           | Edit settings; replication only adds regions (replicas can't be removed)           |
| `--connection` (`http` \| `ftp` \| `s3`), `--save-env`                                      | `zones credentials`                      | Connection type (prompts when omitted); save its variables to `.env`               |
| `--format` (`sdk` \| `rclone` \| `aws` \| `s3cmd` \| `env`), `--read-only`, `--show-secret` | `zones credentials`                      | Client config (`sdk` for HTTP, rest for S3); read-only password; reveal the secret |
| `--zone`, `-z`                                                                              | all `files` commands                     | Storage zone name or ID (defaults to the linked zone)                              |
| `--to`                                                                                      | `files upload`                           | Remote path; a trailing slash uploads into that directory                          |
| `--checksum`, `--content-type`                                                              | `files upload`                           | Send a SHA256 checksum; set the content type                                       |
| `--out`                                                                                     | `files download`                         | Local destination path (defaults to the file name)                                 |
| `--force`                                                                                   | `zones delete`, `files remove`, `unlink` | Skip the confirmation prompts                                                      |

### `bunny scripts`

Manage Edge Scripts. An omitted script ID defaults to `scripts.id` of the nearest `bunny.jsonc`, else the linked script (`.bunny/script.json`).

#### The `scripts` section of `bunny.jsonc`

> **Experimental**: like the rest of `bunny.jsonc`, the section can change in any release.

A project can name its Edge Script, and the file `deploy` uploads, in `bunny.jsonc`:

```jsonc
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "scripts": {
    "id": 12345,
    "main": "dist/index.js",
  },
}
```

| Key            | Description                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `scripts.id`   | The Edge Script the commands act on when no ID is typed. `bunny scripts list` shows the IDs    |
| `scripts.main` | The built file `bunny scripts deploy` uploads when no file is typed, relative to `bunny.jsonc` |

The section also accepts `name`, `type`, `engine`, `pullZones` and `assets` (see `@bunny.net/config`); no command uses them yet. Every key is optional, and a key the section does not have is refused.

- **Which script.** The ID you type, else `scripts.id` of the nearest `bunny.jsonc` (the working directory, then each directory above it), else the linked script, else the command's picker or error. A nearer `bunny.jsonc` without a `scripts` section hides one further up.
- **`scripts.id` and a link that names a script are not used together.** When both are found, the command stops before calling the API: `bunny.jsonc names script 12345 (scripts.id) and .bunny/script.json links script 67890; using both is not supported yet.` Remove one of them. A typed ID skips the check. `link`, and `create` unless `--no-link`, refuse to write a link beside a `bunny.jsonc` that names a script.
- **A file that cannot be used stops the command**: one that does not parse (comments and trailing commas are fine), or an invalid `scripts` section, whose issues are listed. With a typed ID the file is not read, except by `deploy` when no file is typed.
- **`--config <path>` (`-c`)** reads that file instead of the nearest `bunny.jsonc`, whatever its name, on every command that takes a script ID and on `deploy`. `.bunny/script.json` is not read then, a missing file is an error (an ID typed included), and a file that names no script is an error too. `scripts.main` stays relative to the file.
- `bunny scripts env pull` writes `.bunny/.env` beside the `bunny.jsonc` (or `--config` file) that has the section. With an ID typed and no `--config`, it writes it as before: beside the link, else in the working directory.
- `bunny apps` and `bunny sites` keep the section when they save the file.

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

- With `--repo`/`--template-repo` and no `--type`, the type defaults to `standalone`.
- After creating the script, the wizard offers a custom domain ([`domains add`](#bunny-scripts-domains-add) flow).
- `--github-actions` initializes git, keeps `.github/`, and prints the `SCRIPT_ID` repo secret. `--no-github-actions` removes `.github/` and prompts for git init.
- The template's `.changeset/` directory is always removed.

#### `bunny scripts create`

Create an Edge Script on bunny.net for an existing project, without scaffolding.

```bash
# Name from the directory; links .bunny/script.json
bunny scripts create

# Explicit name and type
bunny scripts create my-script --type middleware

# Skip pull zone creation and directory linking
bunny scripts create my-script --no-pull-zone --no-link

# Create and attach a custom domain
bunny scripts create my-script --domain shop.example.com
```

| Flag               | Description                                                                   |
| ------------------ | ----------------------------------------------------------------------------- |
| `--type`           | `standalone` or `middleware` (default: manifest, else prompt)                 |
| `--pull-zone`      | Create a linked pull zone (default: true; `--no-pull-zone` skips)             |
| `--pull-zone-name` | Name for the linked pull zone                                                 |
| `--link`           | Link the directory (default: true; `--no-link` skips)                         |
| `--domain`         | Add a custom domain to the new script's pull zone (prompted when interactive) |

The domain flow is [`bunny scripts domains add`](#bunny-scripts-domains-add).

#### `bunny scripts deploy`

Upload code to an Edge Script and publish it.

```bash
# Deploy and publish
bunny scripts deploy dist/index.js

# Deploy without publishing
bunny scripts deploy dist/index.js --skip-publish

# Deploy to a specific script
bunny scripts deploy dist/index.js 12345

# Deploy the script and the file bunny.jsonc names
bunny scripts deploy
```

With no file, `deploy` uploads `scripts.main` of `bunny.jsonc` (see [the `scripts` section](#the-scripts-section-of-bunnyjsonc)); a missing one is an error that names the key. A single argument is always the file: to deploy `scripts.main` to another script, type both.

| Flag             | Description                                                      |
| ---------------- | ---------------------------------------------------------------- |
| `--skip-publish` | Upload code without publishing                                   |
| `--config`, `-c` | Use this configuration file instead of the nearest `bunny.jsonc` |

Prints the live URL and custom domains. The last deployment wins.

#### `bunny scripts link`

Link the current directory to an Edge Script (writes `.bunny/script.json`).

```bash
# Interactive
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

Show an Edge Script, including its hostnames and their SSL status.

```bash
bunny scripts show <script-id>
bunny scripts show
```

#### `bunny scripts stats`

Show request, CPU, and cost totals, plus a requests chart in text mode (UTC dates). The script resolves as in [Resource resolution](#resource-resolution-and-interactivity).

```bash
bunny scripts stats
bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
bunny scripts stats 12345 --hourly
bunny scripts stats 12345 --output json

# Pick without the link prompt
bunny scripts stats --no-link
```

| Flag       | Description                                                                  |
| ---------- | ---------------------------------------------------------------------------- |
| `--from`   | Start date (YYYY-MM-DD); defaults to 30 days ago                             |
| `--to`     | End date (YYYY-MM-DD); defaults to today                                     |
| `--hourly` | Group statistics by hour instead of by day                                   |
| `--link`   | After an interactive pick, link the directory (`--no-link` skips the prompt) |

#### `bunny scripts delete`

Delete an Edge Script. Confirms twice unless `--force`.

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

List deployments for an Edge Script.

```bash
bunny scripts deployments list
bunny scripts deployments ls
bunny scripts deployments list <script-id>
bunny scripts deployments list --output json
```

##### `bunny scripts deployments publish`

Publish (roll back to) a past release by its ID from `deployments list`.

```bash
bunny scripts deployments publish <release-id>
bunny scripts deployments publish <release-id> <script-id>
bunny scripts deployments publish <release-id> --force
```

| Flag      | Description                  |
| --------- | ---------------------------- |
| `--force` | Skip the confirmation prompt |

#### `bunny scripts env`

Manage environment variables and secrets for an Edge Script. Pass `--id <script-id>` to target a script other than the linked one.

##### `bunny scripts env list`

List environment variables and secrets.

```bash
bunny scripts env list
bunny scripts env ls
bunny scripts env list --output json
```

##### `bunny scripts env set`

Set an environment variable or secret. Names are uppercased. Prompts for omitted arguments, and for a prompted value, whether it is a secret (default yes for credential-like names).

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

Remove an environment variable or secret. Prompts for the name when omitted; confirms unless `--force`.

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

Push a local `.env` file (default: the nearest one) to an Edge Script. Prompts for which variables to push and which are secrets.

- Without a terminal, `--all` is required.
- Secrets are pre-selected by name (`TOKEN`, `SECRET`, `PASSWORD`, `_KEY`, ...). A `--secrets`/`--plain` name not in the file is an error.
- Quoted values may span lines; an unclosed quote is an error. Inline `#` comments are stripped from unquoted values.
- A name that exists as the other type (variable vs secret) is skipped.
- Rejected writes are reported per variable; the command exits non-zero.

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

Manage custom domains on an Edge Script's linked pull zone. Pass `[id]` or `--id <script-id>` for another script, and `--pull-zone <id>` when it has several linked pull zones.

##### `bunny scripts domains add`

Add a custom domain and print the `CNAME` record to create. SSL is not requested by default.

- Interactively, it offers to wait for DNS (up to 10 minutes), then issue a free certificate.
- If the domain is in one of your Bunny DNS zones, it offers to add or repoint the record and issues the certificate immediately.
- If the nameservers point at bunny.net but the zone is not in your account, it offers to create the zone.
- Every DNS write is confirmed first.

```bash
# Add, print DNS instructions, optionally wait
bunny scripts domains add shop.example.com

# Wait for DNS, then enable HTTPS (no prompts)
bunny scripts domains add shop.example.com --wait

# Request SSL now (DNS must already point at bunny.net)
bunny scripts domains add shop.example.com --ssl

# Request SSL without forcing HTTPS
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

Request a free SSL certificate once the domain's DNS points at bunny.net. Redirects HTTP to HTTPS unless `--no-force-ssl`.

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

Remove a custom domain. System hostnames can't be removed.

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

Host static sites on bunny.net. Each site is a **storage zone** holding the files and a **pull zone** serving them, wired together with edge rules. Zones are named `sites-<name>-<suffix>`.

- `sites deploy` uploads to an immutable `deploys/<id>/`, then publishes by retargeting the pull zone's rewrite rule and purging the cache. Rollback moves no files.
- HTML is served with `max-age=0`, static assets with a one-day browser cache.
- Deploy IDs are the git short SHA on a clean working tree, otherwise a content hash. Redeploying identical content is a no-op.

Stored deploys are billed until deleted.

- After publishing, `sites deploy` prunes down to the live and previous deploys.
- `sites.keep` in `bunny.jsonc` keeps the newest N, or `"all"` never prunes. `sites deployments prune` uses it unless `--keep` is passed.
- Sites created before auto-prune keep every deploy until opted in; an interactive deploy asks once.
- Every deploy reports the stored deploy count and total size, and warns when nothing is pruned.

Commands take an optional `[site]` (name or storage zone ID); `deploy`, `ci init`, `deployments publish`, and `deployments delete` use `--site`. The link is `.bunny/site.json` (written by `link`, `create`, or `deploy`), checked before `sites.name` in `bunny.jsonc`. See [Resource resolution](#resource-resolution-and-interactivity).

```bash
# Provision a site
bunny sites create                                    # prompts for a name
bunny sites create my-site                            # served at sites-my-site-<suffix>.b-cdn.net
bunny sites create my-site --region NY
bunny sites create my-site --tier ssd
bunny sites create my-site --domain example.com
bunny sites create my-site --from-zone my-zone        # import an existing zone

# Deploy
bunny sites deploy                                    # detects the framework, offers to build, then deploys
bunny sites deploy ./dist
bunny sites deploy --build                            # `sites.build`, else the detected build
bunny sites deploy --build "npm run build" --env API_URL=https://api.example.com
bunny sites deploy ./dist --site my-site --force
bunny sites deploy ./catalog --deploy-id 20260827-1433-r42
bunny sites deploy ./dist --keep 3

# Deploys: list, publish (roll back), prune, delete
bunny sites deployments list
bunny sites deployments publish a1b2c3d4              # publish a past deploy (alias: promote)
bunny sites deployments publish --previous
bunny sites deployments prune --keep 10
bunny sites deployments delete a1b2c3d4 --force       # never the live or previous deploy

# Custom production domains
bunny sites domains list
bunny sites domains add shop.example.com              # prints the DNS record (or offers to set it in Bunny DNS)
bunny sites domains add shop.example.com --wait
bunny sites domains add shop.example.com --ssl --no-force-ssl
bunny sites domains ssl shop.example.com
bunny sites domains remove shop.example.com --force

# Inspect, open, and force HTTPS on the b-cdn.net system host
bunny sites list                                      # alias: ls
bunny sites show
bunny sites open --print
bunny sites ssl --no-force-ssl

# CI, linking, maintenance
bunny sites ci init                                   # GitHub Actions: push to main goes live
bunny sites ci init --framework astro
bunny sites link my-site
bunny sites unlink
bunny sites delete my-site --keep-storage             # typed-name confirmation
```

**Client-side routing and 404s.** In SPA mode, extensionless paths that aren't files serve `index.html` with a 200; missing assets still 404.

- SPA mode is automatic for single-page frameworks (Vite, Create React App, React Router, Angular, Vue CLI, Ember, Preact, Blazor WebAssembly) whose output has a root `index.html` and no `404.html`.
- `sites.spa` in `bunny.jsonc` or `--spa`/`--no-spa` override detection.
- Output that looks client-routed (one root `index.html` plus scripts) makes an interactive deploy ask once and save the answer to `sites.spa`.
- Otherwise a root `404.html` is served with a 404 status.
- The mode is recorded per deploy and follows rollbacks; `sites show` prints the live one.

A `sites` block in `bunny.jsonc` (`name`, `build`, `dir`, `spa`, `keep`) lets `sites deploy --build` run with no arguments; `sites ci init` generates a matching workflow.

- Without it, the framework is detected from `package.json` deps, a Blazor WebAssembly `.csproj`, `Gemfile`, or a `hugo`/`python`/`zola` config. The lockfile picks the package manager.
- `sites create` offers to scaffold the workflow on GitHub repos.

**Importing an existing zone.** `sites create <name> --from-zone <zone>` turns a storage zone and its pull zone into a site, keeping hostnames, certificates, and DNS.

- The import writes only the site state and edge rules blocking `_bunny/` and `deploys/` at any depth (including nested paths like `docs/_bunny/`). Other edge rules stay.
- The first `sites deploy` adds the remaining rules and cache settings and goes live on the existing hostnames. A wildcard hostname never becomes the production domain.
- Files at the zone root stay in storage but are no longer served.
- The import refuses a zone with a root `deploys` or `_bunny` entry, a pull zone running an edge script, or anything but exactly one storage-backed pull zone. `--region`, `--tier` and `--domain` don't apply.
- `sites delete` deletes both zones of an imported site with everything in them.

`--deploy-id` takes letters, digits, `-`, `_`, `.` (4-64 chars, case-sensitive).

- Reusing an ID for different content asks before replacing (`--force` skips it); the old files are cleared first.
- The live and previous deploys are never replaced in place.

- Content is root-served; direct `/deploys/<id>/` URLs are blocked at the edge.
- Site state lives at `_bunny/site.json` in the storage zone (also blocked). `.bunny/site.json` is only a local pointer; a fresh clone can `sites link`.

**Routing a path to another origin.** An Override Origin URL edge rule never beats the site's storage origin, whatever the rule order. To send a path such as `/api/*` elsewhere:

1. Add its pattern (`*/api/*`) to the match-none conditions of the `bunny sites: serve the published deploy` rule. Deploys keep these exclusions. The dashboard rejects that rule's `/deploys/<id>/` path value, so edit it through the API.
2. Add your own Override Origin URL rule for the path.
3. Give dynamic routes an Override Cache Time of `0` (the pull zone caches for 30 days and ignores query strings).

Every publish warns about Override Origin URL rules the serve rule doesn't exclude, and when it can't confirm the edge serves the new deploy within about 20 seconds.

| Flag                                   | Commands                                                                                 | Description                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `--region`, `--domain`                 | `create`                                                                                 | Storage region (default `DE`); custom production domain                               |
| `--tier`                               | `create`                                                                                 | `hdd` or `ssd` (`DE` only); fixed at creation                                         |
| `--from-zone`                          | `create`                                                                                 | Import an existing storage zone (name or ID) and its pull zone                        |
| `--site`                               | `deploy`, `ci init`, `deployments publish`, `deployments delete`                         | Site name or storage zone ID (defaults to the linked site)                            |
| `--build [cmd]`, `--env`, `--env-file` | `deploy`                                                                                 | Build first (bare flag: configured or detected build); build-time env                 |
| `--force`                              | `deploy`                                                                                 | Deploy unchanged content; replace an existing `--deploy-id` without asking            |
| `--deploy-id`                          | `deploy`                                                                                 | Custom deploy ID, used exactly as given                                               |
| `--spa`, `--no-spa`                    | `deploy`                                                                                 | SPA mode on or off; overrides `sites.spa` and detection                               |
| `--previous`                           | `deployments publish`                                                                    | Publish the previous deploy (instant rollback)                                        |
| `--keep`                               | `deploy`, `deployments prune`                                                            | Recent deploys to keep (plus live and previous); on `deploy`, this run only           |
| `--ssl`, `--wait`, `--force-ssl`       | `domains add`                                                                            | Issue SSL now; wait up to 10 minutes for DNS, then issue; `--no-force-ssl` keeps HTTP |
| `--force-ssl`                          | `ssl`                                                                                    | Force HTTP→HTTPS on the system host; `--no-force-ssl` allows plain HTTP               |
| `--framework`                          | `ci init`                                                                                | Framework preset for the build steps (default: detected)                              |
| `--force`                              | `ci init`                                                                                | Overwrite an existing workflow file                                                   |
| `--print`                              | `open`                                                                                   | Print the URL instead of opening a browser                                            |
| `--link`                               | `create`, `deploy`, `show`, `ci init`, `deployments list`, `deployments publish`         | Link the directory to the site; `--no-link` never links                               |
| `--keep-storage`                       | `delete`                                                                                 | Keep the storage zone and its deploy files                                            |
| `--force`, `-f`                        | `create --from-zone`, `deployments publish`/`prune`/`delete`, `domains remove`, `delete` | Skip the confirmation prompts                                                         |

### `bunny stream`

> **Preview**: `bunny stream` is in public preview; commands and flags may still change.

Manage bunny.net Stream:

- **`libraries`** (aliases `library`, `lib`): libraries and their **`player`** and **`security`** settings.
- **`videos`** (alias `video`): videos, their **`captions`**, and the paid `encode`, `transcribe`, and `smart`.
- **`collections`** (alias `collection`): groups of videos in a library.
- **`link`** / **`unlink`**: same as `libraries link` / `unlink`.
- **`regions`**: replication region codes.
- **`import`**: move a library in from another platform ([below](#bunny-stream-import)).

Video commands use the library's own API key, printed only by `credentials`.

`libraries` commands take the library as an optional positional (name or numeric ID); all other stream commands take `--lib`/`--library`. The link is `.bunny/stream.json`; see [Resource resolution](#resource-resolution-and-interactivity).

- Omitted video, collection, and caption IDs open a picker interactively and error otherwise.
- Omitted files (`videos upload`, `videos captions add`) offer matching files in the working directory.
- `videos fetch` prompts for the URL, `captions add` for the language, `captions remove` offers the video's caption languages.
- `libraries create` offers to link, to add videos, and to save `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, and `BUNNY_STREAM_CDN_HOSTNAME` to `.env` (as the [Stream examples](https://github.com/BunnyWay/examples/tree/main/stream) expect).

There is no `videos create`: use `videos upload` (local file) or `videos fetch` (URL).

```bash
# Libraries
bunny stream libraries list
bunny stream libraries create                        # prompts for the name
bunny stream libraries create my-library             # DE main region; asks whether to replicate (LA, NY preselected)
bunny stream libraries create my-library --replication-regions NY,LA   # DE alone for no replication
bunny stream libraries create my-library --link --save-env
bunny stream libraries create my-library --force     # DE only, not linked, no .env
bunny stream libraries show my-library               # never prints API keys
bunny stream libraries update my-library             # interactive: name, resolutions, transcribing
bunny stream libraries update my-library --resolutions 720p,1080p
bunny stream libraries update my-library --transcribing --transcribing-languages en,de
bunny stream libraries update my-library --keep-original --mp4-fallback --content-tagging
bunny stream libraries update my-library --add-replication-regions SYD   # can't be removed later
bunny stream libraries credentials my-library        # library ID + API key, masked
bunny stream libraries credentials my-library --show-secret --read-only
bunny stream libraries credentials my-library --rotate   # reset the API key (confirms first)
bunny stream libraries credentials my-library --save-env
bunny stream regions                               # DE is the fixed main region; LA, NY suggested replicas

# Player and security settings (per library)
bunny stream libraries player show my-library
bunny stream libraries player update my-library --color "#FF7755" --speeds 0.5,1.0,1.15,2.0 --heatmap
bunny stream libraries player update my-library --no-controls
bunny stream libraries player reset my-library       # confirms first
bunny stream libraries security show my-library      # token key masked
bunny stream libraries security update my-library --embed-token --block-direct-access --allow-referrer example.com
bunny stream libraries security update my-library --drm-basic
bunny stream libraries security show my-library --rotate   # reset the token key; signed URLs stop working
bunny stream libraries delete my-library             # confirms with the video count

# Link the working directory to a library (also `libraries link` / `unlink`)
bunny stream link my-library
bunny stream unlink

# Adding videos
bunny stream videos upload ./video.mp4              # linked library
bunny stream videos upload                          # pick a video file from the current directory
bunny stream videos upload ./video.mp4 --lib 12345 --title "Launch demo"
bunny stream videos upload ./video.mp4 --collection 8a7b6c5d-...
bunny stream videos fetch https://example.com/video.mp4 --lib 12345
bunny stream videos fetch https://example.com/video.mp4 --header "Authorization: Bearer abc"

# Videos within a library (GUIDs come from `videos list`)
bunny stream videos list
bunny stream videos list --lib 12345 --search launch
bunny stream videos list --collection 8a7b6c5d-...
bunny stream videos show 1a2b3c4d-...               # includes caption languages and the Direct Play URL
bunny stream videos update 1a2b3c4d-... --title "Launch demo"
bunny stream videos update 1a2b3c4d-... --chapters '[{"title":"Intro","start":0,"end":30}]'
bunny stream videos thumbnail 1a2b3c4d-... --file ./thumb.jpg   # or --url
bunny stream videos resolutions 1a2b3c4d-...        # configured, encoded, and stored
bunny stream videos storage 1a2b3c4d-...            # bytes per rendition, original, thumbnails, previews
bunny stream videos cleanup 1a2b3c4d-... --non-configured --dry-run
bunny stream videos stats 1a2b3c4d-...              # views and watch time
bunny stream videos embed 1a2b3c4d-... --expires 1h   # signed when embed tokens are on
bunny stream videos delete 1a2b3c4d-...

# Collections
bunny stream collections list
bunny stream collections create Tutorials
bunny stream collections show 8a7b6c5d-...
bunny stream collections update 8a7b6c5d-... --name Guides
bunny stream collections delete 8a7b6c5d-...        # deletes the videos inside it too

# Caption files (manual captions, not paid transcription)
bunny stream videos captions add ./captions.vtt 1a2b3c4d-... en --label "English"
bunny stream videos captions add                    # pick the file, the video, then the language
bunny stream videos captions remove 1a2b3c4d-... en

# Paid operations
bunny stream libraries create my-library --encoding-tier premium --codecs x264,vp9
bunny stream videos encode 1a2b3c4d-...             # re-encode with the current settings
bunny stream videos transcribe 1a2b3c4d-... --target-languages en,de
bunny stream videos smart 1a2b3c4d-... --title --chapters
```

- Deleting a library deletes all its videos; deleting the linked library also removes `.bunny/stream.json`. Deleting a collection deletes every video in it.
- On destructive and paid commands, `--force` also disables the pickers.
- `libraries update` sends only the fields you pass. With no flags it opens a prefilled editor; unattended runs need at least one flag.
- `videos upload` creates the entry, then sends the bytes. On failure, an entry with no bytes is deleted; otherwise it is kept with a warning naming its GUID.
- Files over 2 GB upload resumably (TUS) in 64 MiB chunks, retrying from the server's offset. A cancelled upload starts over.
- `videos fetch` queues a server-side download and returns. It reports no video ID; the video appears in `videos list` once encoded.
- `videos cleanup` deletes renditions, MP4 fallbacks, or the original. `--dry-run` also lists `--resolutions` the video lacks and skips the confirmation. `--output json` adds a `plan` with `items` and `notPresent`.
- `videos update --collection ""` removes a video from its collection.
- `videos captions add` sends a `.vtt` or `.srt` and reports the API validator's errors and warnings.

**Paid operations.** `--encoding-tier premium` bills each output codec per minute of encoded video. `encode`, `transcribe`, and `smart` state their cost before running.

- `videos encode` regenerates every output, transcribing again only if the library's transcribing languages changed.
- `videos transcribe` costs $0.10 per language-minute, counting the source and each target language once. The estimate is exact with `--source-language`, a range without it.
- On a library that transcribes automatically, `transcribe` warns while the video is still encoding that it may bill twice.
- `videos smart` reads a caption track: transcribed tracks are `<code>-auto`, uploaded files the plain code, and `en` falls back to a sole `en-auto`.
- Without `--source-language`, `smart` reads the only track or the single `-auto` track, otherwise asks (unattended runs require the flag).
- With no captions, `smart` shows the estimated cost (video minutes × (source + library default languages) × $0.10) and offers to transcribe first with the same generate flags. Unattended runs stop unless `--transcribe` is passed. `--force` never approves a transcription.

The tables below omit `--lib`/`--library`.

Library flags (`bunny stream libraries ...`):

| Flag                                                                                                      | Commands                                             | Description                                                                 |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `--name`                                                                                                  | `update`                                             | New name (`create` takes it as a positional)                                |
| `--replication-regions`                                                                                   | `create`                                             | Replicas besides DE; can't be removed later                                 |
| `--add-replication-regions`                                                                               | `update`                                             | Add replication regions (add-only)                                          |
| `--mp4-fallback`, `--early-play`, `--keep-original`, `--multi-audio` (and `--no-` forms)                  | `create`, `update`                                   | Encoding settings; `--early-play` needs and exposes originals               |
| `--content-tagging` / `--no-content-tagging`                                                              | `update`                                             | Content tagging (not at create time)                                        |
| `--player-version` (`1` \| `2`)                                                                           | `create`                                             | 1 = legacy, 2 = current                                                     |
| `--encoding-tier` (`free` \| `premium`)                                                                   | `create`, `update`                                   | Premium adds JIT encoding and extra codecs                                  |
| `--jit` / `--no-jit`                                                                                      | `create`, `update`                                   | Just-in-time encoding                                                       |
| `--codecs`                                                                                                | `create`, `update`                                   | `x264`, `vp9`, `hevc`, `av1` (all but `x264` need premium)                  |
| `--resolutions`                                                                                           | `create`, `update`                                   | `240p` through `2160p`                                                      |
| `--transcribing` / `--no-transcribing`                                                                    | `create`, `update`                                   | Automatic transcribing (billed per use)                                     |
| `--transcribing-languages`                                                                                | `create`, `update`                                   | Caption languages (e.g. `en,de`)                                            |
| `--transcribing-title`, `--transcribing-description`, `--transcribing-chapters`, `--transcribing-moments` | `create`, `update`                                   | Generate each field from the transcript                                     |
| `--read-only`, `--show-secret`                                                                            | `credentials`                                        | Use the read-only key; reveal it                                            |
| `--rotate`                                                                                                | `credentials`                                        | Reset the key (or the read-only key), then show it                          |
| `--save-env` / `--no-save-env`                                                                            | `create`, `credentials`                              | Save the `BUNNY_STREAM_*` variables (with the shown key) to `.env`, or skip |
| `--no-add-videos`                                                                                         | `create`                                             | Skip the add-videos offer                                                   |
| `--force`, `-f`                                                                                           | `update`, `unlink`, `delete`, `credentials --rotate` | Skip the prompts (required without a TTY)                                   |

Player flags (`bunny stream libraries player update`):

| Flag                                                                               | Description                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `--language`                                                                       | Player UI language (ISO 639-1)                                           |
| `--font`, `--color`                                                                | Font family; control colour (hex)                                        |
| `--caption-color`, `--caption-background`, `--caption-size`                        | Captions appearance                                                      |
| `--controls`                                                                       | Controls to show; bare flag restores defaults; `--no-controls` hides all |
| `--speeds`                                                                         | Playback speeds: presets 0.25–4 or custom values                         |
| `--custom-html`                                                                    | File of custom HTML/CSS for the player head                              |
| `--heatmap`, `--remember-position`, `--compact-controls`, `--captions-in-playlist` | On/off toggles (with `--no-` forms)                                      |
| `--legacy-player` / `--no-legacy-player`, `--player-version`                       | Legacy (1) or current (2) player                                         |

`player reset` restores the dashboard defaults (`en`, Rubik, `#FF7755`, white captions on black at 20, default controls and speeds).

Security flags (`bunny stream libraries security update`):

| Flag                                            | Description                                                  |
| ----------------------------------------------- | ------------------------------------------------------------ |
| `--direct-play`                                 | Allow playback from the direct video URL                     |
| `--allow-referrer`, `--remove-allowed-referrer` | Allowed domains (repeatable; wildcards like `*.example.com`) |
| `--block-referrer`, `--remove-blocked-referrer` | Blocked domains (repeatable)                                 |
| `--block-direct-access`                         | Block requests with no `Referer` header                      |
| `--embed-token`, `--cdn-token`, `--token-ip`    | Embed view tokens; CDN tokens; bind CDN tokens to viewer IP  |
| `--drm-basic`                                   | MediaCage Basic DRM (not on Enterprise DRM libraries)        |

All boolean flags take `--no-` forms.

- `security update` applies settings, then each domain change, skipping ones in place. On failure it stops, reports what landed, and exits non-zero; re-running is safe.
- CDN token state and the token key come from the library's linked pull zone.
- `security show --rotate` resets the key for both CDN and embed view tokens; URLs signed with the old key stop working.

Video flags (`bunny stream videos ...`):

| Flag                                                                                                       | Commands                            | Description                                     |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------- |
| `--title`                                                                                                  | `upload`, `fetch`, `update`         | Title (default: file name); prompts on `update` |
| `--collection`                                                                                             | `upload`, `fetch`, `list`, `update` | Collection to add to, or filter by              |
| `--thumbnail-time`                                                                                         | `upload`, `fetch`                   | Thumbnail frame time (ms) at ingest             |
| `--header`                                                                                                 | `fetch`                             | Origin header as `"Name: value"`; repeatable    |
| `--search`                                                                                                 | `list`                              | Filter by search term                           |
| `--chapters`, `--moments`                                                                                  | `update`                            | Replace chapters or moments (JSON array)        |
| `--url`, `--file`                                                                                          | `thumbnail`                         | Image URL or local file; exactly one            |
| `--resolutions`, `--non-configured`, `--all`, `--original`, `--mp4`, `--outputs` (`hls` \| `mp4` \| `all`) | `cleanup`                           | What to delete; at least one required           |
| `--dry-run`                                                                                                | `cleanup`                           | Preview without deleting                        |
| `--heatmap`, `--play-data`                                                                                 | `stats`                             | Show the heatmap or playback data instead       |
| `--from`, `--to`, `--hourly`                                                                               | `stats`                             | Range (UTC) and bucket size                     |
| `--force`, `-f`                                                                                            | `delete`, `cleanup`                 | Skip the prompts (required without a TTY)       |

Collection and caption flags:

| Flag            | Commands                                       | Description                                  |
| --------------- | ---------------------------------------------- | -------------------------------------------- |
| `--name`        | `collections update`                           | New name (`create` takes it as a positional) |
| `--search`      | `collections list`                             | Filter by search term                        |
| `--label`       | `videos captions add`                          | Player label (default: language code)        |
| `--force`, `-f` | `collections delete`, `videos captions remove` | Skip the prompts (required without a TTY)    |

Paid video command flags (`bunny stream videos ...`):

| Flag                                                                                      | Commands     | Description                                                      |
| ----------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------- |
| `--target-languages`, `--source-language`                                                 | `transcribe` | Target languages; spoken language                                |
| `--generate-title`, `--generate-description`, `--generate-chapters`, `--generate-moments` | `transcribe` | Also generate each field                                         |
| `--title`, `--description`, `--chapters`, `--moments`                                     | `smart`      | What to generate; at least one is required                       |
| `--source-language`                                                                       | `smart`      | Caption track to read, e.g. `en` or `en-auto`                    |
| `--transcribe`                                                                            | `smart`      | Transcribe a captionless video first (paid); required unattended |
| `--overwrite`                                                                             | `transcribe` | Replace the existing transcription; override library defaults    |
| `--force`, `-f`                                                                           | `smart`      | Disable the pickers                                              |

#### `bunny stream import`

Move a video library into Stream from **Vimeo**, **AWS S3**, **Wistia**, **Mux**, **Cloudflare Stream**, **JW Player**, or **Brightcove**. bunny.net fetches each file by URL; the command queues and tags every video, then returns (`--wait` stays until all are encoded).

The library resolves as in [Resource resolution](#resource-resolution-and-interactivity); the picker can also create a new library. `--dry-run` neither creates nor links, and `--resume` never creates a library.

```bash
bunny stream import                                  # pick the library and source, enter credentials
bunny stream import --library 12345 --source vimeo --dry-run   # show the plan
bunny stream import --library 12345 --source vimeo       # confirms, then imports
bunny stream import list --source vimeo                       # folders and their IDs
bunny stream import list --source vimeo --videos              # every video
bunny stream import --library 12345 --source vimeo --folder 987654
bunny stream import --library 12345 --source s3 --bucket my-videos --prefix 2024/ --force
bunny stream import --library 12345 --source vimeo --wait
bunny stream import --library 12345 --source vimeo --resume
bunny stream import status --library 12345 --source vimeo
```

Source folders (Vimeo and Wistia projects, Brightcove folders, first-level S3 prefixes) become collections of the same name. `--folder` is rejected for Mux, Cloudflare Stream, and JW Player.

Each video carries a per-source metaTag (`vimeoId`, `s3Source`, `wistiaId`, `muxAssetId`, `cfStreamId`, `jwPlayerId`, `brightcoveId`), so re-runs never duplicate a video:

- Finished videos are skipped; videos still fetching or encoding are left alone.
- Failed videos are imported again (the failed copy stays).
- A video fetched but not tagged by a crashed run is tagged from the saved state.
- Videos imported by [vimeo2bunny](https://www.npmjs.com/package/vimeo2bunny) are recognised.

**Large imports.**

- On HTTP 422 or 503 fetch failures, the gap between videos widens from 15 seconds to 2 minutes, narrowing after 10 consecutive hand-offs.
- Over 500 Vimeo videos defaults to `--concurrency 2 --delay 10 --request-timeout 120` (at most 360 videos an hour) with an estimated hand-off time. Passed flags win, with a warning if more aggressive.
- After such failures, the summary suggests `--concurrency 1 --delay 30`, and the in-run retry uses that pace.
- `--output json` reports the settings under `pacing`.

Credentials come from the environment variables below (also in `bunny stream import --help`).

- Interactively, it prompts for missing required values, then offers to save them per profile to `$XDG_CONFIG_HOME/bunnynet/stream-import-credentials.json` (default `~/.config/...`, owner-only).
- Environment variables override saved values. Saved values are removed only when the source rejects them.
- Unattended runs fail naming the missing variables.
- With `--source` omitted, it uses the one source whose credentials are all set, otherwise prompts (or errors).

| Source       | Variables                                                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vimeo`      | `VIMEO_ACCESS_TOKEN` (scopes `public`, `private`, `video_files`; downloads need a Standard plan or above)                                                                                                                                                           |
| `s3`         | `S3_BUCKET`, `AWS_REGION` (or `AWS_DEFAULT_REGION`; defaults to `us-east-1`); optional `S3_PREFIX`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `S3_PRESIGNED_URL_TTL`, `S3_ENDPOINT` (or `AWS_ENDPOINT_URL_S3`) for S3-compatible providers |
| `wistia`     | `WISTIA_ACCESS_TOKEN`                                                                                                                                                                                                                                               |
| `mux`        | `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`                                                                                                                                                                                                                                  |
| `cloudflare` | `CLOUDFLARE_API_TOKEN` (Stream:Edit), `CLOUDFLARE_ACCOUNT_ID`                                                                                                                                                                                                       |
| `jwplayer`   | `JWPLAYER_API_KEY` (v2), `JWPLAYER_SITE_ID`                                                                                                                                                                                                                         |
| `brightcove` | `BRIGHTCOVE_CLIENT_ID`, `BRIGHTCOVE_CLIENT_SECRET` (CMS video read), `BRIGHTCOVE_ACCOUNT_ID`                                                                                                                                                                        |

For S3:

- Leave both AWS keys unset to use the default credential chain; setting only one is an error.
- With `S3_ENDPOINT` set, download URLs must be on that host.
- The IAM policy needs `s3:ListBucket` and `s3:GetObject`.
- Only video extensions are imported; `.ts` needs `--include-ts` (or `S3_INCLUDE_TS=true`).

Progress is saved to `$XDG_STATE_HOME/bunnynet/stream-import/<account>/<source>-<library>.json` (default `~/.local/state/...`).

- The confirmation defaults to No. A whole-source run warns if the new-video count changed after confirming.
- Videos beyond Bunny's limits (over 72 hours, or above 2160p on Vimeo, Wistia, and Cloudflare Stream) are flagged before you confirm.
- `--dry-run` writes nothing: no state file, no link, nothing in the library.
- `--resume` retries failed videos, works outstanding ones, and tags fetched-but-untagged ones. It keeps the run's `--folder` unless you pass another.
- `--resume` skips videos Bunny rejected permanently (over limits, invalid framerate, corrupt original), videos gone from the source, and videos that failed 3 times. A plain re-run skips the rejected ones too.
- The confirmation says when a run will delete (`--clean-failed`, `--retry-stalled`).
- Ctrl-C stops queuing, saves progress, prints the `--resume` command, and exits 130. A second Ctrl-C exits at once.
- Videos still encoding: exit 0; the run stays open until `status` sees them finish.
- Failed videos: exit 1, listed with Bunny's reason. In a terminal it offers to retry them (not with `--force`).
- With JIT encoding, a video counts as imported once its JIT playlists exist.

With `--output json`, every document carries an `outcome`:

- Stopped before importing (`no_videos`, `nothing_new`, `dry_run`): `{ outcome, library, source, folder, dryRun, truncated, summary }`. `summary.processingOnBunny` counts videos still encoding; name lists stop at 10000 (`truncated`).
- Imported (`imported`, or `paused` on Ctrl-C): `{ outcome, library, source, folder, dryRun, status, waited, queued, completed, processing, failed, collections, warnings, statePath, elapsedMs }`. On `paused`, `library` and `statePath` may be null. Each `failed` entry is `{ name, sourceId, error }`.
- Declining the confirmation prints nothing.

| Flag                                | Description                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| `--library`, `--lib`                | Destination library name or ID                                                                 |
| `--source`, `-s`                    | Source platform: `vimeo`, `s3`, `wistia`, `mux`, `cloudflare`, `jwplayer`, `brightcove`        |
| `--folder`                          | Import one source folder only (Vimeo, S3, Wistia, Brightcove)                                  |
| `--dry-run`                         | Print the plan without importing                                                               |
| `--resume`                          | Continue the saved import for this source and library                                          |
| `--wait`                            | Stay until every video is encoded, with live progress                                          |
| `--force`, `-f`                     | Skip the confirmation prompt (required without a TTY)                                          |
| `--concurrency`, `-c`               | Videos imported in parallel, 1 to 20 (default 3; 2 for a large Vimeo import)                   |
| `--delay`                           | Seconds between starting two videos, 0 to 600 (default 0; 10 for a large Vimeo import)         |
| `--bucket`, `--prefix`, `--url-ttl` | S3 bucket, prefix, and pre-signed URL lifetime in seconds (3600 to 604800)                     |
| `--include-ts`                      | S3: also import `.ts` files (off by default)                                                   |
| `--clean-failed`                    | Retry rejected and thrice-failed videos, deleting failed copies first                          |
| `--retry-stalled`                   | Delete and re-import videos stuck at zero bytes past 30 minutes                                |
| `--request-timeout`                 | Seconds before one HTTP request gives up, 1 to 3600 (default 30; 120 for a large Vimeo import) |
| `--video-timeout`                   | Seconds per video hand-off (and encode wait with `--wait`), 60 to 86400 (default 5400)         |
| `--processing-timeout`              | With `--wait`, seconds per video encode, 60 to 86400 (default 3600); raises `--video-timeout`  |

`bunny stream import list` browses a source (no library needed):

- Default: folder IDs (what `--folder` takes), names, and video counts. `--videos` lists every video; `--folder <id>` one folder's.
- Takes the S3 `--bucket`/`--prefix` overrides.
- JSON: `{ source, supportsFolders, folders, uncategorized, videos, truncated }`.

`bunny stream import status` reads the saved run (pass `--source` if several platforms imported into the library) and prints each queued video's status, encode percentage, size, and queue time.

- A video processing with no data after 30 minutes is marked `(stalled?)`; re-run with `--retry-stalled`.
- Exits 1 when any video failed. Leaves the state file alone while an import is running.
- JSON: `{ library, source, status, completed, processing, failed, stalled, stalledAfterMinutes, saved, videos }`, one `videos` row per queued video.

### `bunny apps`

> **Preview**: `bunny apps` is in public preview; commands and flags may still change.
>
> **Experimental**: the `bunny.jsonc` format is extremely experimental and can change at any time, including in patch releases.

Deploy container apps to Magic Containers. An app is one or more containers sharing a localhost network.

- The live app is the source of truth: each setting has its own command, and `bunny.jsonc` is optional once the app exists.
- The first `bunny apps deploy` builds from local source (your `Dockerfile` or a generated one), picks an image from a connected registry, or deploys an image URL.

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

Manage cloud sandboxes on Magic Containers. Each sandbox is an isolated Ubuntu container with Node.js, Bun, Python (plus `uv`), the bunny CLI, Claude Code, `git`, `gh`, `ripgrep`, `fd`, `jq`, `tmux`, `sqlite3`, `tree`, and `fzf`.

- A 10 GB persistent volume is mounted at `/workplace` (the default working directory); `/workplace/bin` is on the PATH.

- Claude Code needs `ANTHROPIC_API_KEY` at create time (via `--env-file`), or a login inside the sandbox.
- Config persists in `/workplace/.claude` (Claude Code) and `/workplace/.config` (bunny CLI, `gh`).
- Sandbox credentials (app ID, SSH endpoint, agent token) are saved in `~/.config/bunnynet.json` by default.

#### `bunny sandbox create`

Create and start a sandbox. Returns once SSH is reachable.

```bash
# Create a sandbox with the default name "sandbox"
bunny sandbox create

# Create a named sandbox
bunny sandbox create my-sandbox

# Create in a specific region
bunny sandbox create my-sandbox --region NY

# Persistent environment variables
bunny sandbox create my-sandbox -e NODE_ENV=production -e PORT=8080

# Load variables from a file (e.g. ANTHROPIC_API_KEY for Claude Code)
bunny sandbox create my-sandbox --env-file .env
```

| Flag         | Alias | Description                                        | Default |
| ------------ | ----- | -------------------------------------------------- | ------- |
| `--region`   |       | Region ID to deploy in (e.g. `AMS`, `NY`, `LA`, …) | `AMS`   |
| `--env`      | `-e`  | Environment variable as `KEY=VALUE` (repeatable)   |         |
| `--env-file` |       | Load environment variables from a dotenv file      |         |

Variables persist; `--env` overrides `--env-file`. Change them with [`bunny sandbox env`](#bunny-sandbox-env); add public URLs with [`bunny sandbox url add`](#bunny-sandbox-url-add).

#### `bunny sandbox list`

List sandboxes saved in the local config.

```bash
bunny sandbox list
bunny sandbox ls          # alias
```

Columns: Name, App ID, SSH.

#### `bunny sandbox delete`

Delete a sandbox and permanently destroy its Magic Containers app.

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

Run a command in a sandbox over SSH. The command's exit code is propagated.

```bash
# Run a command
bunny sandbox exec my-sandbox ls -la

# Run in a different directory
bunny sandbox exec my-sandbox --cwd /tmp env

# Use -- before commands with flags
bunny sandbox exec my-sandbox -- cat /etc/os-release

# Temporary environment variables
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

Variables apply to this command only.

#### `bunny sandbox files`

Manage sandbox files over SFTP. A bare sandbox name targets `/workplace`; `<sandbox>:<path>` targets a path (relative paths resolve against `/workplace`).

```bash
# List /workplace
bunny sandbox files list my-sandbox
bunny sandbox files ls my-sandbox    # alias

# List a specific directory
bunny sandbox files list my-sandbox:/workplace/src
bunny sandbox files list my-sandbox:src

# JSON fields: name, type, size, mode
bunny sandbox files list my-sandbox --output json
```

Columns: Name, Type (`file`/`directory`/`symlink`/`other`), Size, Mode (octal permissions).

`cp` copies one file between your machine and a sandbox. Exactly one path must be `<sandbox>:<path>`.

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

Uploads keep the local file mode. Directory and sandbox-to-sandbox copies are not supported. The old `bunny sandbox cp` prints the `files cp` equivalent.

#### `bunny sandbox ssh`

Open an interactive bash shell at `/workplace`. `exit` or Ctrl-D closes it.

```bash
bunny sandbox ssh my-sandbox

# Temporary environment variables for the session
bunny sandbox ssh my-sandbox -e DEBUG=1 --env-file .env
```

| Flag         | Alias | Description                                      | Default |
| ------------ | ----- | ------------------------------------------------ | ------- |
| `--env`      | `-e`  | Environment variable as `KEY=VALUE` (repeatable) |         |
| `--env-file` |       | Load environment variables from a dotenv file    |         |

#### `bunny sandbox url`

Manage public CDN endpoints for sandbox ports.

##### `bunny sandbox url add`

Expose a port as a public HTTPS endpoint and print its URL once provisioned.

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

List a sandbox's endpoints (built-in `api` and `ssh` are hidden).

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

Manage a sandbox's persistent environment variables. Changes redeploy the sandbox, restarting processes.

##### `bunny sandbox env set`

Set variables, merging with the existing set.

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

List persistent variables (`AGENT_TOKEN` is hidden).

```bash
bunny sandbox env list my-sandbox
bunny sandbox env ls my-sandbox    # alias
```

Columns: Name, Value.

##### `bunny sandbox env remove`

Remove variables. Unset names are skipped; if none match, it errors without redeploying.

```bash
bunny sandbox env remove my-sandbox NODE_ENV
bunny sandbox env rm my-sandbox API_URL LOG_LEVEL    # alias
bunny sandbox env unset my-sandbox API_URL           # alias
```

### `bunny api`

Send an authenticated request to any bunny.net API endpoint.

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

The method is case-insensitive. Paths are relative to `https://api.bunny.net` (`/database/...` for Database, `/mc/...` for Magic Containers).

### `bunny completion`

Print a shell completion script.

```bash
bunny completion >> ~/.zshrc   # zsh; use ~/.bashrc for bash

# fish
mkdir -p ~/.config/fish/completions && bunny completion > ~/.config/fish/completions/bunny.fish
```

`bunny login` prints the line for your shell.

## Global Options

| Flag        | Alias | Description                                                  | Default   |
| ----------- | ----- | ------------------------------------------------------------ | --------- |
| `--profile` | `-p`  | Configuration profile to use                                 | `default` |
| `--verbose` | `-v`  | Enable verbose output                                        | `false`   |
| `--output`  | `-o`  | Output format: `text`, `json`, `table`, `csv`, or `markdown` | `text`    |
| `--api-key` |       | API key (takes priority over profile and environment)        |           |
| `--version` | `-V`  | Show version (a bare `bunny -v` works too)                   |           |
| `--help`    |       | Show help                                                    |           |

### Resource resolution and interactivity

DNS zones, storage zones, Stream libraries, scripts, and sites share these rules:

- A resource resolves from the explicit argument, then the directory's link (`.bunny/<resource>.json`, written by `link`), then an interactive picker.
- After a picker choice, the command offers to link the directory. Destructive commands never offer.
- Non-interactive runs (`--output json`, no TTY, or `--force`) error instead of prompting.
- Post-create offers (link the directory, save to `.env`) are answered by flags such as `--link`/`--no-link` and `--save-env`, and skipped when non-interactive.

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

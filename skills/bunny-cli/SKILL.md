---
name: bunny-cli
description: Manage bunny.net resources from the command line (databases, DNS, Edge Storage, Edge Scripts, static sites, sandboxes, Stream video libraries and imports, authentication, and raw API requests) and query a Bunny Database from application code with `@bunny.net/database-client`. Use when working with bunny.net (pullzones, DNS zones/records, databases, Edge Storage zones and files, Edge Scripts, Magic Containers, static-site hosting/deploys, cloud sandboxes, Stream video libraries, uploads, collections, captions, and transcription, moving a video library into Bunny Stream from Vimeo, S3, Wistia, Mux, Cloudflare Stream, JW Player, or Brightcove), invoking the `bunny` CLI, or making authenticated API calls to api.bunny.net.
---

# bunny.net CLI Skill

The bunny.net CLI (`bunny`) manages bunny.net resources from the command line. Use `bunny <command> --help` for full flag details on any command.

## Critical: Authentication

Commands require an API key. Authenticate first with `bunny login`, which opens a browser-based auth flow and stores the key in a local profile. Alternatively, set `BUNNYNET_API_KEY` as an environment variable or pass `--api-key` directly.

Config is stored in (first match wins):

- `$XDG_CONFIG_HOME/bunnynet.json`
- `~/.config/bunnynet.json`
- `~/.bunnynet.json`
- `/etc/bunnynet.json`

**When something goes wrong, check auth first**: run a quick `bunny api GET /user` to verify your key works. If using profiles, confirm the right one is active with `--profile`.

## Quick Start

```bash
# authenticate
bunny login

# install this skill for AI coding tools (AGENTS.md + .claude/skills; --global for ~/.claude/skills)
bunny skills install

# make a raw API request
bunny api GET /pullzone
bunny api GET /user

# manage databases
bunny db create
bunny db list
bunny db shell
bunny db migrations apply                             # run pending migrations/*.sql files
bunny db migrations apply --pattern "*/migration.sql" # opt into a nested ORM layout

# manage Edge Scripts
bunny scripts init
bunny scripts deploy dist/index.js
bunny scripts list

# manage cloud sandboxes (isolated containers with Claude Code inside)
bunny sandbox create my-sandbox -e ANTHROPIC_API_KEY=sk-ant-...
bunny sandbox exec my-sandbox -- bun install
bunny sandbox url add my-sandbox 3000

# manage Edge Storage
bunny storage zones create my-zone --region DE --pull-zone
bunny storage files upload ./photo.png --to images/
bunny storage zones credentials my-zone --connection s3

# manage DNS
bunny dns zones create example.com
bunny dns zones nameservers example.com               # is the registrar delegated to bunny yet?
bunny dns records add example.com api A 198.51.100.1
bunny dns records preset google-workspace example.com # apply a preset record set
bunny dns records list example.com

# host a static site
bunny sites create my-site                            # provision (served at sites-my-site-<suffix>.b-cdn.net)
bunny sites deploy ./dist                             # deploy a directory and publish it as the live site
bunny sites domains add example.com --wait            # custom production domain
bunny sites deployments publish --previous --force    # instant rollback

# manage Bunny Stream video
bunny stream libraries create my-library --link --save-env --no-add-videos   # link this directory, write .env
bunny stream videos upload ./video.mp4 --title "Launch demo"
bunny stream videos list

# import a video library into Bunny Stream
bunny stream import list --source vimeo                        # browse folders first
bunny stream import --library 12345 --source vimeo --dry-run   # plan first
bunny stream import --library 12345 --source vimeo --force     # hand every video to Bunny
bunny stream import status --library 12345                     # encoding progress
```

## Decision Tree

Use this to route to the correct reference file:

- **Authenticate or switch profiles** -> `references/auth.md`
- **Database management (create, list, show, link, delete, shell, studio, migrations, regions, tokens)** -> `references/database.md`
- **Querying a database from application code (`@bunny.net/database-client`: connect, prepare, bind, batch, types, errors)** -> `references/database-client.md`
- **DNS (zones, delegation checks, records, presets, BIND import/export, DNSSEC, logging, Scriptable DNS scripts)** -> `references/dns.md`
- **Edge Scripts (init, create, deploy, link, stats, deployments/rollback, env vars, custom domains)** -> `references/scripts.md`
- **Static sites (create, deploy, rollback, custom domains, GitHub Actions)** -> `references/sites.md`
- **Edge Storage (zones, files, connection credentials, S3/FTP/HTTP, custom domains)** -> `references/storage.md`
- **Sandboxes (create, exec, ssh, files list/cp, public URLs, persistent env vars, Claude Code auth)** -> `references/sandbox.md`
- **Bunny Stream (libraries, player/security settings, video upload/fetch/embed/cleanup, captions, collections, encoding, transcription, smart titles/chapters)** -> `references/stream.md`
- **Import a video library into Bunny Stream (Vimeo, S3, Wistia, Mux, Cloudflare Stream, JW Player, Brightcove; browse, dry run, resume, status)** -> `references/stream-import.md`
- **Make raw API requests** -> `references/api.md`
- **CLI doesn't have a command for it** -> use `bunny api` as a fallback (see `references/api.md`)

## Global Flags

Available on every command:

| Flag        | Short | Default   | Description                                               |
| ----------- | ----- | --------- | --------------------------------------------------------- |
| `--profile` | `-p`  | `default` | Configuration profile to use                              |
| `--verbose` | `-v`  | `false`   | Enable verbose/debug output                               |
| `--output`  | `-o`  | `text`    | Output format: `text`, `json`, `table`, `csv`, `markdown` |
| `--api-key` |       |           | API key (takes priority over profile and env)             |

## Environment Variables

| Variable                 | Description                                                                   |
| ------------------------ | ----------------------------------------------------------------------------- |
| `BUNNYNET_API_KEY`       | API key (overrides profile)                                                   |
| `BUNNYNET_API_URL`       | API base URL (default: `https://api.bunny.net`)                               |
| `BUNNYNET_DASHBOARD_URL` | Dashboard URL for browser-based auth flow (default: `https://dash.bunny.net`) |
| `NO_COLOR`               | Disable colored output                                                        |

## Anti-Patterns

- **Forgetting to authenticate**: Run `bunny login` first. Without it, commands fail with a missing API key error. Use `bunny api GET /user` to verify.
- **Hardcoding API keys in scripts**: Use `BUNNYNET_API_KEY` env var or `--api-key` flag instead of embedding keys. Better yet, use `bunny login` profiles.
- **Relying on prompts in automation**: Prompts require an interactive terminal; piped answers are not supported. In scripts, CI, and agent sessions, pass every value as a flag. A command that would need a prompt without a terminal does not wait: it fails with exit code 1 and names the flag to pass. Read what the error says the flag does before retrying with it, and never treat the failure as success.
- **Adding `--force` by habit**: On most commands `--force` skips the confirmation of a destructive action (a delete), so pass it when you mean the action. On `bunny scripts deploy` it does two other things. It creates a new script and a new pull zone, without asking, each time `bunny.jsonc` has a `scripts.name` and no `scripts.id`, unless a `.bunny/script.json` beside that file names a script (not under `-c <path>`, where no link is read: the named file alone decides, so `deploy --force -c <path>` beside such a link still creates a script): pass it for that once, on purpose, then commit the `bunny.jsonc` it writes. And in a project with `scripts.assets` it answers yes to the deploy's one question, which is asked only when the deploy would create a zone, replace a pull zone's origin, take over an edge rule that runs another script, sync into a storage zone that holds files and that no deploy has synced, or remove every stored file while uploading none: read the lines the deploy prints on stderr before you pass it, since they say what will be changed. Never add it to `deploy` by default, and never in a pipeline whose `bunny.jsonc` has no `scripts.id`. In a pipeline, leave `--force` out. Once the zones exist and their ids are committed in `bunny.jsonc`, a deploy asks nothing; one that would create or re-point something fails there, with the lines that say what, instead of doing it unseen. A script made with `bunny scripts create` or `bunny scripts init --deploy` needs no `--force` to deploy: `create` writes `scripts.id` into the `bunny.jsonc` of the directory it runs in (or into the file `-c` names) (and makes the file when there is none), and `init --deploy` into the new project's, so commit that file. A project `init` made without `--deploy` has `scripts.name` and no id: `bunny scripts create` in it, once, makes the script. See `references/scripts.md`.

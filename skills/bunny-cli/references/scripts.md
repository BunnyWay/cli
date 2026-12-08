# Edge Scripts Commands

All Edge Script commands live under `bunny scripts`. Most accept an optional `SCRIPT_ID`. When omitted, the ID is resolved in this order:

1. Explicit `SCRIPT_ID` — a trailing `[id]` positional on most commands, or the `--id` flag on `env set` / `env remove` / `env push` (which already use positionals for the variable name/value or the file)
2. `scripts.id` of the nearest `bunny.jsonc` (working directory, then upward), when that file has a `scripts` section. A nearer `bunny.jsonc` without the section hides one further up that has it. `-c <path>` replaces the search: that file, of any name, is the only one read (every command but `list`, `docs`, `init`).
3. A link: `.bunny/script.json`, written by versions of `bunny scripts link` and `init` before they recorded in `bunny.jsonc`; no command writes one now. Without a `scripts` section, the nearest one. With a section that has no `id`, only the one in the directory of that `bunny.jsonc`, and it is merged (below). Under `-c` no link is read or merged.
4. Interactive prompt (suppressed in `--output json` mode: pass an ID, or set `scripts.id` in a committed `bunny.jsonc`)

This holds for `show`, `stats`, `delete`, `deploy` and every `env`, `deployments` and `domains` command. In a project whose `bunny.jsonc` has a `scripts` section (a "configured" project):

- **Once `scripts.id` is set, no link is used**, a link nearer to the working directory included. An ID typed wins, and then nothing in the project is written, `delete` excepted: see its entry.
- **A link beside the file is merged.** When the section has no `id` and `.bunny/script.json` in the same directory names a script, any of these commands except `delete`, the read-only ones included, writes that id into `bunny.jsonc`, removes the link file, and goes on: `✓ Wrote scripts.id <id> to <path> and removed <link>. Commit <path>.` on stderr. This moves one developer's linked script into the committed file: tell the user, and commit `bunny.jsonc` only when that script is the one the project means. When the id cannot be written, a warning says to add `"id": <id>` to the section by hand, and the link is used until then. `deploy` (and only `deploy`) may merge and then fail later (file missing, logged out).
- **A link there that cannot be used fails the command** (exit 1): a symbolic link, a `.bunny` that is a symbolic link, a directory, a file over 64 KiB, an unreadable file. The hint: `Remove it, or set scripts.id in <path>.`
- **No `scripts.id`, no link, no ID typed**: under `--output json`, and on `domains` and `delete` in every mode, the command fails with `<path> names no script.` Set `scripts.id` in the file, or pass an ID (`bunny scripts list` shows them). When the section has a `name` (a project `bunny scripts init` made without `--deploy`), the error reads `<path> names no script: it has scripts.name "<name>" and no scripts.id.`, and the hint (on every command but `delete`) starts ``Run `bunny scripts create` in <directory> to create it and write its id``: run `create` in the directory of that `bunny.jsonc` (`this directory` when it is the working one), since `create` writes only the working directory's file. In a terminal, `show`, `stats`, `env` and `deployments` open the picker and then offer to write `scripts.id` (`--link` yes, `--no-link` no). Without a terminal they fail with `A script is required.`
- **`bunny scripts link` in the directory of that `bunny.jsonc`** fills a section that has no `id`, does nothing with `--id` of the script it names, and refuses otherwise (exit 1, nothing written): change `scripts.id` by hand. **Do not run it from a directory below**: it makes a new `bunny.jsonc` there, which hides the project's, and `deploy` there loses the project's `main`, `assets` and `pullZones`.
- A 404 on the script the file names adds the hint `<path> names it as scripts.id. Correct or remove it there.`
- An invalid or unreadable `bunny.jsonc` fails these commands, and `deploy` always. With an ID typed, the others pass over the file and act on that script, touching nothing of the project. `link` refuses such a file in the working directory whatever is typed, a blank one included.
- When the script comes from a `bunny.jsonc` above the working directory, stderr says `Using <path> (script <id>)` (under `-c`, whenever the named file is not in the working directory), or `Using <path>` with no id when it comes from a link beside that file. With an ID typed there is no such line, except on `deploy`, which also takes its file from `bunny.jsonc`.

`bunny scripts deploy` also takes its file from the section: `scripts.main`, an argument winning over it. `bunny scripts deploy` with no argument then deploys what the file names; `bunny scripts deploy --id <id>` deploys `scripts.main` to another script. A single positional is always the file. A section with `scripts.name`, no `scripts.id` and no link beside the file names a script to create: `bunny scripts deploy --force` creates it with a pull zone (`scripts.type`: `standalone` by default, or `middleware`), writes `"id"` into that `bunny.jsonc`, then the new pull zone as `"pullZones": [{ "id", "name" }]` when the section lists none, and deploys to it; without `--force` it stops with exit 1 and creates nothing. A deploy that created its script adds `Created` (`Id`, `Name`, `Type`, `Hostname`, `ConfigFile`) to `Id`, `File`, `Published` under `--output json`. The creation is never asked about: `--force` is the only yes it takes. Run it once and commit the file: every `deploy --force` without the id creates another script, so never put `--force` in a pipeline that starts from a file without `scripts.id`. If stderr says a script "may have been created" (the API's answer was lost: no network, a 5xx, an answer that could not be read), do not run `deploy --force` again: the JSON document then holds only the failure, and a retry creates a second script and pull zone. Run `bunny scripts list`, and if a new script of that name is there, write its id as `scripts.id` first.

Under `--output json` every key of a command's document is PascalCase. An error keeps the CLI's lower-case keys: `{ "error", "hint", "status", "field", "validationErrors" }` (all but the first only when they apply).

When the script is chosen via the interactive prompt, these commands (`show`, `stats`, `env`, `deployments`) offer to remember it as `scripts.id` in `bunny.jsonc`: in a configured project `Write scripts.id <id> to <path>?`, into the nearest file's section, here or above; else `Create bunny.jsonc with scripts.id <id> ("<name>")?` or `Write scripts.id <id> ("<name>") to bunny.jsonc?`, which make or extend the working directory's `bunny.jsonc` as `link` does. Outside a configured project the question is not asked where `link` would refuse (a warning says why), nor in a directory with no `bunny.jsonc` below one with no section (a line says why; `--link` makes the file there anyway). Pass `--link` to accept without the prompt, or `--no-link` to skip it.

`-c <package>/<file>` acts as running from that file's directory, except that no `.bunny/script.json` is read. In a package that still has one, run from its directory without `-c`, or record the script first with `bunny scripts link -c <file> --id <id>`. A missing file fails the readers (exit 1); `create` and `link` make it. A remedy printed under `-c` includes it, quoted for a POSIX shell when the path needs it; one that names `<other id>` needs the id filled in. A file not named `bunny.jsonc` is invisible to `bunny sites`, to every other namespace that reads `bunny.jsonc`, and to `bunny scripts` without `-c`.

## Typical workflows

```bash
# New project from scratch: scaffold, create remote script, deploy
bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy
cd my-script
bunny scripts deploy dist/index.js

# Existing project: create the remote script, then deploy
bunny scripts create            # writes bunny.jsonc (scripts.id, name, type, pull zone) + creates a pull zone
bunny scripts deploy dist/index.js   # commit bunny.jsonc

# Existing remote script: link the directory (writes scripts.id into bunny.jsonc)
bunny scripts link
bunny scripts deploy dist/index.js

# Existing remote script, bunny.jsonc has a scripts section with no "id": run `bunny scripts link --id <id>` there (or set "id" by hand), then
bunny scripts deploy
```

`init` writes the `bunny.jsonc` of the project it makes (see its entry). `create` writes one, always, unless `--no-link` is passed. It writes the `bunny.jsonc` of the working directory (never one above) in one write: a new file with `$schema`, `version` and a `scripts` section; the section added to a file that has none; or the keys a section with no `id` lacks (`id`, `name`, `type`, `pullZones`). It writes no `.bunny/script.json`, and removes one in that directory that names no script (the type-only file an older `init` left). So after `create` the directory is a configured project: commit `bunny.jsonc`, deploy without `--force`, and do not run `bunny scripts link` there for another script (it refuses; for the same one it writes nothing). `create` refuses, before creating anything, in a directory that is already another script's or whose `bunny.jsonc` cannot take the record: see its entry.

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

- `--repo`/`--template-repo` without `--type` takes the template's `scripts.type` from its `bunny.jsonc`, else `standalone`; that is the document's `Type` and the kind `--deploy` and every later `create` make.
- `init --output json` asks nothing: pass `--name`, and `--type` unless `--template-repo` is given. It prints `Directory`, `Type` (`standalone` or `middleware`), `Template` (`Custom` for a repository), `GithubActions`, `DependenciesInstalled`, and `Script` (`Id`, `Name`, `Hostname`) only when `--deploy` created one. Progress lines go to stderr.
- A custom repository's dependencies are installed only with `--install` (or a yes at the terminal): without it, a scripted run skips the install and reports `DependenciesInstalled: false`. A catalogue template is installed without asking when `--name` is given; the wizard asks. `--no-install` is `--skip-install`; `--install --skip-install` is refused.
- `init` records the project in `<dir>/bunny.jsonc`, after the install and before git: `scripts.name` (the directory's base name) and `scripts.type`, and with `--deploy` the new script's id and pull zone (`Wrote the scripts section of <dir>/bunny.jsonc (script <id>). Commit it: …`). It writes no `.bunny/script.json`. A template's `bunny.jsonc` is kept, but its `scripts.id`, `scripts.pullZones` and `scripts.assets.binding` (the template author's records) are removed and its `scripts.name` replaced, each with a warning on stderr (`Removed scripts.id (<id>) from <dir>/bunny.jsonc: it named the template's script.`). Its `scripts.type` is kept: when it differs from `--type`, a warning says that later creations make the template's type; tell the user, and set `"type"` in the file if they meant the flag. After `init`, `bunny scripts create` in the project creates a script named after the directory, and `bunny scripts deploy <file> --force` creates it from the section. `init` changes only `<dir>/bunny.jsonc` and `<dir>/.bunny`: a `bunny.jsonc` or `.bunny/script.json` in a directory below (a worker's own) is kept as the template wrote it, and a command run in that directory uses it. Each one that names a script, a pull zone or a binding gets a warning on stderr (``<file> names script 4101 of the template's, and init did not change it: remove it, and run `bunny scripts` commands from <dir>, not from inside <subdirectory>.``), exit unchanged: tell the user, and do what it says before running commands in that directory. The search reads at most 8 MiB; when it stops there, a warning says that files below were not all checked.
- **`init` fails with exit 1, keeping the project**, when it cannot record the project in that file: a symbolic link, a file it cannot read or parse, a key of `scripts` written twice or a comment beside a record of the template's, no `version` it knows, a file it cannot write. Nothing is created and git does not run (stderr says `Git was not initialized in <dir>.` without `--skip-git`). Under `--output json` the error document replaces `init`'s. Do what `hint` says to `<dir>/bunny.jsonc`, then run the command it ends with (`bunny scripts create` in `<dir>`, with `--type <kind>` when it names one); do not run `init` again on the same name, which is taken.
- `init --deploy` judges the project again before the login and before creating: a refusal there is exit 1 too. Otherwise a creation that fails, a missing login, or an answer that cannot be read is a warning and exit 0, with `Script` absent from the document; a script created and then not recorded is exit 1, with `create`'s warning saying what to do (do not create it again). `DependenciesInstalled: false` does not mean that no code of the template ran. If the warning says the script "may exist", check `bunny scripts list` before creating one.
- A template is code that runs on the machine: its install scripts, and, in the next `bunny` command in the project, its `bunfig.toml` and its `.env` (which can redirect where the API key is sent). The removal of its records is not a protection, and keeps commands off the template's script only in the project's own directory. Use templates the user trusts.
- `bunny.jsonc` in the new project makes `bunny sites` commands there stop reading a `bunny.jsonc` above it (`create` does the same in its directory).
- With `--github-actions`, git is initialized automatically and the `SCRIPT_ID` to add as a GitHub repo secret is printed after script creation.
- The interactive wizard offers an optional custom domain after creating the script (same DNS + HTTPS flow as `domains add`). If the domain is in one of the account's Bunny DNS zones, it offers — after confirmation — to add or repoint the DNS record, then issues SSL straight away since DNS is already live on bunny's resolvers. A domain delegated to bunny's nameservers with no zone in the account gets an offer to create the zone first.

---

## `bunny scripts create` — Create a remote Edge Script

Creates the script on bunny.net without scaffolding a project. Use when a local project already exists and needs a remote script before `deploy`.

```bash
bunny scripts create                                  # named by scripts.name of bunny.jsonc, else by the directory; recorded in bunny.jsonc
bunny scripts create my-script --type middleware
bunny scripts create my-script --no-pull-zone --no-link
bunny scripts create my-script --domain shop.example.com
```

| Flag               | Description                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--type`           | Script type: `standalone` or `middleware` (default: `scripts.type` of `bunny.jsonc`, else the type `.bunny/script.json` remembers; asked in a terminal) |
| `--pull-zone`      | Create a linked pull zone (default: true). Use `--no-pull-zone` to skip.                                                                                |
| `--pull-zone-name` | Name for the linked pull zone                                                                                                                           |
| `--link`           | Record the new script in this directory's `bunny.jsonc` (default: true). Use `--no-link` to skip.                                                       |
| `--domain`         | Add a custom domain to the new script's pull zone (prompted when interactive)                                                                           |

`create --output json` asks nothing and prints `Id`, `Name`, `Type` (`standalone` or `middleware`), `Hostname`, `Linked`, `CustomDomain`. `Linked` is `true` when `bunny.jsonc` was written, and stderr says it: `Wrote bunny.jsonc (script <id>). Commit it: …` for a new file, `Wrote the scripts section of <path> (script <id>). Commit it: …` otherwise. The name is the one typed, else `scripts.name` of a section with no `id`, else the directory's name. It needs a type: `--type`, else `scripts.type` of that section, else the one an older `bunny scripts init` wrote to `.bunny/script.json`; with none it fails with `Script type is required.` before creating anything. When the section gave a default, stderr says `Using <path> (scripts.name, scripts.type)` first, naming the keys used: in a repository you did not write, that file chose the script's name and type. With `--domain` the domain is added and nothing more; if that fails the document gains `CustomDomainError` and the exit code is 1, and the script exists: do not create it again.

- **`create` refuses before creating anything** (exit 1, no request sent, no file changed) when the working directory cannot be this script's project. It never asks to replace a link and never replaces one. Read `hint` and do what it says; `--no-link` creates the script and records nothing, where the hint names it:
  - `This directory is linked to script <id> (<link>).` (a `.bunny/script.json` names a script; with no `scripts` section here, one in a directory above counts too) and `<path> names script <id> already (scripts.id).`: the directory is another script's. Ask the user whether they mean a second script before passing `--no-link`.
  - `<path> has no version this CLI can add a scripts section under (…).`, `Could not read <path> (<code>).`, `<path> holds no configuration.` (empty, or comments only), `<path> cannot be used (…)` or `is not a valid scripts configuration (…)`, `<path> cannot take the new script (the file is read-only | a comment is where it would go).`, `bunny.jsonc cannot be created in this directory (<code>).`: the file is in the way. Do what the hint says to the file; ask the user before passing `--no-link`, which leaves the new script recorded nowhere.
  - `Could not read <link> (<code>).` or `<link> cannot be used: <why>.`: the hint is `Remove <link>.`, or `Make <link> readable, or remove it.` when the file may not be read (`EACCES`, `EPERM`: it may name a script, so make it readable and run `create` again before removing it), or `Make .bunny a directory, or pass --no-link.` `--no-link` does not get past an unreadable link file: it reads it too, for the type.
- **If the write fails after the creation** the exit code is 1, the script exists, and the domain step is skipped: `Created script "<name>" (<id>), but could not record it in <path>.` with the hint `The script exists: do not create it again.` The warning before it, on stderr, gives the id and exactly what to put in the file (`Write it with: …`, `Replace it with: …` for a new file that may be there, incomplete, `Add to it: …`, `Add to its scripts section: …`, `Put <path> back with …` for a file that is gone, or `Set scripts.id to <id> in it`). Do that by hand; do not run `create` again. When the warning says the file names another script now, write nothing: tell the user that the new script, `<id>`, is recorded nowhere.
- **If stderr says the script "may have been created"** (``Script "<name>" may have been created: <why>. Run `bunny scripts list` before creating it again.``), the API's answer was lost or could not be read: check `bunny scripts list` before retrying, since a second `create` may make a second script of the same name.
- Do not interrupt `create` while it says `Creating script…`: the first Ctrl-C waits for the creation and the write, and a second can leave a script whose id is written nowhere.
- After `create` and then `delete`, `bunny.jsonc` keeps `scripts.name`, `scripts.type` and `scripts.pullZones` without an `id`: the next `create` there fills the section again, and `deploy --force` creates a script under that name.

---

## `bunny scripts deploy` — Upload and publish code

```bash
bunny scripts deploy dist/index.js                    # deploy and publish
bunny scripts deploy dist/index.js --skip-publish     # upload without publishing
bunny scripts deploy dist/index.js 12345              # target a specific script
```

| Flag             | Description                                                                             |
| ---------------- | --------------------------------------------------------------------------------------- |
| `--skip-publish` | Upload code without publishing or syncing assets                                        |
| `--force`, `-f`  | Create the script `bunny.jsonc` names, and answer yes to what a deploy with assets asks |

After publishing, the live URL and any custom domains are printed. The last deployment always wins, whether triggered by GitHub Actions or a manual CLI deploy.

### Static assets (`scripts.assets`, `scripts.pullZones`)

```jsonc
"scripts": {
  "id": 12345,
  "main": "dist/index.js",
  "pullZones": [{ "id": 67890, "name": "my-script" }],
  "assets": { "directory": "./public", "binding": "my-script-assets" }
}
```

- `assets.directory` (required beside `assets`): the directory to serve, relative to `bunny.jsonc`, inside the project, not the directory of `main` nor one that holds it (the deployed file is placed where it really is: a symbolic link to a file inside the directory is refused too). `assets.binding`: the storage zone's name (used when the account has it, created otherwise); left out, the name is `sz-<8 hex>-<script name>`, made from the account's id and the script's name.
- `pullZones`: each entry has an `id`, a `name`, or both. With an `id`, that pull zone is set up and the `name` is a label. With a `name` alone, a pull zone of that name is created and its id written into the entry. With no list, one pull zone named after the script is created and written to the file. `pullZones` without `assets` is accepted and unused.
- With `assets`, `bunny scripts deploy` creates the storage zone when missing, uploads the files that differ, removes stored files that are not in the directory, creates the missing pull zones, makes every listed pull zone serve from the storage zone and adds or updates two edge rules on each (the script answers a path that is no file, and every `POST`), then uploads and publishes the code. Files are synced before any pull zone is touched; a failure stops what follows, and no code is uploaded after a failed sync or pull zone. Deploying again resumes.
- After it creates the storage zone, `deploy` can wait for storage to accept the new zone's password: up to ten reads, with 31 s of waiting in all. Stderr says so once (`Storage zone "<name>" does not accept its password yet. Trying again for up to 31s.`). The deploy is not stuck, so do not interrupt it. If it then fails with the hint `Deploy again: a zone of that name is found and used.`, run the same deploy again: the zone is found by name and used, not created a second time.
- Names beginning with a dot are neither uploaded nor removed (`.env`, `.git`), `.well-known` aside. A symbolic link under the directory fails the deploy; a hard link is uploaded as a file.
- **It asks one question** (`Go ahead?`) when it would create a zone, sync into a storage zone that holds files and was never synced by a deploy, remove every stored file while uploading none, replace a pull zone's origin, or make a rule run this script where it runs another. The lines before the question, on stderr, say which. When none applies, nothing is asked (a second deploy of an unchanged project asks nothing). Under `--output json`, or without a terminal, it does not ask: without `--force` it prints the lines and fails with `This deploy needs a confirmation.` and the hint `Pass --force to go ahead.`, having done nothing. Read the lines, then pass `--force` if they are what the user wants. A storage zone whose marker (`.bunny/assets.json`) names another script is refused even with `--force`.
- `--output json` adds `PullZones` (array of `Id`, `Name`, `Hostname`, `Created`, `OriginChanged`), `StorageZone` (`Id`, `Name`, `Created`) and `Assets` (`Synced`, `Uploaded`, `Removed`, `Unchanged`, `NotRemoved`). When the assets were not synced, `Assets` is `{ "Synced": false }` and the two zone keys are absent. Without `scripts.assets` none of the three is there. With assets, no `Live at` line goes to stdout and custom domains are not printed; the addresses are in `PullZones`.
- **Exit code 1 with the result document** (not an error document) means everything was done except some removals: `Assets.NotRemoved` lists the stored files still served. Deploy again to remove them.
- **An error document may have no `hint`.** Under `--output json`, when the API could not be reached (exit code 2, `error` holds `Could not reach the bunny.net API`), the document has no `hint` and the remedy is on stderr only, in the warning before the error: `Pull zone "<name>" may have been created. Look for it on the dashboard; if it is there, add its id to scripts.pullZones in <path>.`, `Storage zone "<name>" may have been created. Deploy again: …`, `The assets are synced; no code was uploaded. Deploy again.` Read stderr before retrying a deploy with assets: retried blind after a pull zone that may exist, the retry tries to create a second zone of the same name.
- `--skip-publish` with assets uploads the code and nothing else: no zone is read or changed, the assets directory is not checked, stderr says `Assets not synced: --skip-publish.`, and the document has `Assets: { "Synced": false }`.
- `bunny scripts deployments publish` (a rollback) never syncs assets: the stored files stay those of the last deploy.
- `bunny scripts deploy --id <other>` with assets: with `assets.binding` set it is refused when the storage zone is marked for a script that is not the typed one, which it is once the project's own script was deployed there (`Storage zone "<name>" is marked for a script other than <typed id>, the id given.`, hint `Deploy without that id: the storage zone a project names serves one script.`). Do not change `assets.binding` to get past it: that moves the project's own script to another zone on its next deploy. With `binding` left out, a storage zone named after the typed script is used or created and the listed pull zones are re-pointed to it and made to run the typed script. Do this only on purpose.
- `bunny scripts delete` leaves the storage zone, its files, its marker and `scripts.pullZones`. A later `deploy --force` that creates a new script sets up the zones the list still names.
- The file is not checked for trust: with `--force`, whatever `bunny.jsonc` names is published, emptied or re-pointed on the account of whoever runs the deploy.
- `BUNNYNET_STORAGE_URL` (a loopback address only) sends storage requests to a fake; when it is in effect stderr says `Storage requests go to <address> (BUNNYNET_STORAGE_URL).` If that line appears on a real deploy, a `.env` in the working directory sets the variable: stop and tell the user.

---

## `bunny scripts link` — Link the current directory

Writes `scripts.id` (and `name`, `type` when the section has none) into the working directory's `bunny.jsonc`, making the file or the section when there is none, and removes a `.bunny/script.json` there; never a file above: one `bunny.jsonc` per script, the nearest winning. `-c <path>` records in that file instead, and touches no `.bunny/script.json`.

From a subdirectory of a project it makes a second `bunny.jsonc` that hides the project's (stderr: `<above> is not used here: this directory now has its own bunny.jsonc.`): run it in the project's directory, or ask the user first.

Refused (exit 1, before the login, nothing written) beside a section that names another script (`To link script <id> instead, change scripts.id in bunny.jsonc by hand.`), and beside a `bunny.jsonc` that cannot be read, is blank, has no usable `version`, cannot be written, or has a comment in the way; each hint says what to fix.

A `bunny.jsonc` that is a symbolic link is written through, out of the project included.

A DNS script is refused after it is read (exit 1, nothing written): pass its id to each `bunny scripts` command. `bunny dns scripts link <id>` links it for `bunny dns scripts` only.

Stderr says `Wrote bunny.jsonc (script <id>). Commit it.`: ask the user before committing, since the file is shared.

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
bunny scripts show                                    # the project's script (scripts.id, else the link)
```

`--output json` prints documents the CLI defines: PascalCase keys, UTC instants, `null` for a missing value. `list` is an array sorted by name; each script has `Id`, `Name`, `Type` (`standalone`, `middleware`), `LastModified`, `DefaultHostname`, `SystemHostname`, `CurrentReleaseId`, `PullZones` (`Id`, `Name`, `Hostname`), `Integration`, `MonthlyRequests`, `MonthlyCpuTimeMs`, `MonthlyCost`. `show` adds `Variables` (`Id`, `Name`, `DefaultValue`, `Required`) and `Hostnames` (`Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType`, `CertificateKeyType`). `show` can also print `Type: "dns"`. The deployment key is not printed. If the hostnames of a linked pull zone cannot be read, `show` still succeeds: it prints a warning on stderr in every format and lists the hostnames it could read.

---

## `bunny scripts stats` — Usage statistics

Request, CPU, and cost totals plus a per-bucket requests-served bar chart (text mode). Defaults to the last 30 days. With no ID, no `scripts.id` and no link, prompts to pick a script and offers to remember it as `scripts.id` in `bunny.jsonc`; in `--output json` mode it errors instead.

```bash
bunny scripts stats
bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
bunny scripts stats 12345 --hourly
bunny scripts stats 12345 --output json
bunny scripts stats --no-link                         # interactive pick without the offer to remember it
```

| Flag       | Description                                                                           |
| ---------- | ------------------------------------------------------------------------------------- |
| `--from`   | Start: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to 30 days ago            |
| `--to`     | End: `YYYY-MM-DD`, or an ISO 8601 date and time; defaults to today                    |
| `--hourly` | Group statistics by hour instead of by day                                            |
| `--link`   | Remember the picked script as `scripts.id` in `bunny.jsonc` (`--no-link`: do not ask) |

Dates are UTC: `2026-05-01` is midnight UTC, `2026-05-01T10:00` is UTC unless it carries a zone (`Z`, `+02:00`). Other forms (`2026/05/01`, `May 1 2026`) are refused before any request.

`--output json` prints `From`, `To` (the instants asked for, or `null`), `Hourly`, `TotalRequests`, `TotalCpuTimeMs`, `AverageCpuTimeMs`, `TotalMonthlyCost` and `Buckets` (`Time`, `Requests`, `AverageCpuTimeMs`, `TotalCpuTimeMs`; `null` where the API reported nothing for that step).

---

## `bunny scripts delete` — Delete a script

Requires double confirmation (or `--force`). Under `--output json`, or with no terminal, `--force` is required.

```bash
bunny scripts delete <script-id>
bunny scripts delete                                  # the project's script (scripts.id, else the link)
bunny scripts delete <script-id> --force
```

In a configured project `delete` also updates the project's files once the script is deleted, whether the ID was typed or not: it removes `scripts.id` when it is the deleted script (`✓ Removed scripts.id from <path>.`; the section stays) and removes `.bunny/script.json` beside the file when it names the deleted script (`✓ Removed <link>.`). It never merges a link. When a file could not be updated the exit code is still 0 and, in text mode, a warning on stderr says what to remove by hand: do it, or the next command is sent to a script that does not exist. `--output json` prints nothing on stderr about the files; the document says it: `{ "Id", "Deleted" }`, plus `ConfigFile` and `IdRemoved` when `bunny.jsonc` named the deleted script and `LinkFile` and `LinkRemoved` when the link beside it named the script or could not be read. Each pair is left out otherwise. A `false` has its reason beside it: `IdNotRemoved` is `held` (the id cannot be taken out of the text alone, for a comment beside it or a number written as `1e3`: remove `scripts.id` by hand) or `write-failed` (with `IdNotRemovedCode`; check the file, it may be damaged); `LinkNotRemoved` is `not-removed` (the link names the deleted script: remove it) or `not-read` (look at it), with `LinkNotRemovedReason`. Ctrl-C during the request stops it as before; once the API has answered, the project's files are still updated.

---

## Deployments

### `bunny scripts deployments list`

```bash
bunny scripts deployments list                        # the project's script (alias: ls)
bunny scripts deployments list <script-id>
bunny scripts deployments list --limit 10            # at most ten, newest first
bunny scripts deployments list --output json
```

Without `--limit` it shows what the API returns in one request. With it, it shows at most that many, newest first; a bare or repeated `--limit` is an error. `--output json` prints an array, newest first: `Id`, `Uuid`, `Status` (`live`, `archived`), `Author`, `AuthorEmail`, `Note`, `CommitSha`, `ReleasedAt`, `PublishedAt` (`null` when never published). The release's code is not printed.

### `bunny scripts deployments publish` — Roll back to a past release

Re-publishes an earlier release by its release ID (from `deployments list`) without touching the current code. It does not sync static assets. Confirms unless `--force`; under `--output json`, or with no terminal, `--force` is required.

```bash
bunny scripts deployments publish <release-id>
bunny scripts deployments publish <release-id> <script-id>
bunny scripts deployments publish <release-id> --force
```

| Flag      | Description                                                                           |
| --------- | ------------------------------------------------------------------------------------- |
| `--force` | Skip the confirmation prompt                                                          |
| `--link`  | Remember the picked script as `scripts.id` in `bunny.jsonc` (`--no-link`: do not ask) |

---

## Environment variables

All `env` subcommands default to the project's script (`scripts.id` of `bunny.jsonc`, else the linked script). `env list` and `env pull` take a trailing `[id]`; `env set`, `env remove` and `env push` use `--id <script-id>` (their positionals are the variable name and value, or the file). All accept `--link` (see the resolution note above).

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

A script's domains live on its linked pull zone: these commands operate on that pull zone. They default to the project's script (`scripts.id` of `bunny.jsonc`, else the linked script) and never open a picker. Pass a trailing `[id]` (or `--id`) to target another script, and `--pull-zone <id>` when a script has multiple linked zones. (`bunny scripts hostnames` is a hidden alias.)

### `bunny scripts domains add`

SSL is **not** requested by default — a free certificate can only be issued once DNS points at bunny.net, so the command prints the `CNAME` record to create. Interactively it offers to wait for DNS propagation (up to 10 minutes) and issues the certificate automatically.

```bash
bunny scripts domains add shop.example.com            # print CNAME, optionally wait
bunny scripts domains add shop.example.com --wait     # wait for DNS, then enable HTTPS — no prompts
bunny scripts domains add shop.example.com --ssl      # request SSL now (DNS must already point at bunny.net)
bunny scripts domains add shop.example.com --ssl --no-force-ssl
bunny scripts domains add shop.example.com 12345      # another script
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

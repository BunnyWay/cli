---
"@bunny.net/cli": minor
"@bunny.net/config": minor
---

feat(scripts): the `bunny scripts` commands read a `scripts` section of `bunny.jsonc`, and `deploy --force` creates the script it names.

```jsonc
{
  "version": "2026-05-11",
  "scripts": { "id": 12345, "main": "dist/index.js" },
}
```

With that section, `bunny scripts deploy` needs no argument: the script is `scripts.id` and the file `scripts.main`, an argument winning over each. Every other command that needs a script (`show`, `stats`, `delete`, `env`, `deployments`, `domains`) uses `scripts.id` too when no id is typed. `scripts.engine` (`kind`, `compatibilityDate`) is accepted and checked; nothing is done with it yet. The first step towards static assets for Edge Scripts.

What changes for a project **with** a `scripts` section:

- The script of `show`, `stats`, `delete`, `deploy` and the `env`, `deployments` and `domains` commands is the id typed, else `scripts.id`. With `scripts.id` set, no link is used: where a `.bunny/script.json` and `scripts.id` name different scripts, these commands now act on `scripts.id`, `env set` and `delete --force` included. A link nearer to the working directory than the `bunny.jsonc` is not read either.
- When the section has no `id`, a `.bunny/script.json` in the directory of that `bunny.jsonc` (and nowhere else) is merged: the command writes its id into the file as `scripts.id`, removes the link file, prints `Wrote scripts.id <id> to <path> and removed <link>. Commit <path>.` on stderr, and goes on with that script. Every command above does it except `delete`, the ones that only read included, with no flag. What it costs:
  - The merge moves one developer's linked script into the committed file.
  - The link's remembered type goes with the file: `bunny scripts create` with no `--type` and no terminal then fails there where it had a default.
  - `deploy`, and only `deploy`, merges before it checks its file and the login, so a deploy that then fails has already written the id and removed the link.
  - A merge that cannot be finished (a comment where the id would go, a refused write, a link that cannot be removed) does not fail the command: a warning says what to do by hand. The first two are repeated on every run until the id is in the file; the third is said once, since the link is no longer read.
- A link there that cannot be used fails the command (exit 1) instead of counting as no link: a symbolic link, a `.bunny` that is a symbolic link, something that is not a file, a file over 64 KiB, a file the system will not read. A project whose `.bunny` is itself a symbolic link fails this way until `scripts.id` is set.
- With no `scripts.id`, no link beside the file and no id typed: `show`, `stats`, `env` and `deployments` open the picker as before and then offer to write the pick as `scripts.id` (`Write scripts.id <id> to <path>?`; `--link` answers yes, `--no-link` no). Under `--output json`, and on `domains` and `delete` in every mode, the command fails with `<path> names no script.` in place of `No script ID provided and no linked script found.` `deploy` fails with the same message when the section has no `name`; with one, see the creation below.
- `delete`, once the script is deleted, removes `scripts.id` from the file when it names that script, and removes a link beside the file that names it, whether the id was typed or not. It never merges a link. When a file cannot be updated the exit code is still 0 and, in text mode, a warning says what to remove. Under `--output json` nothing is printed about the files; the document says it: it gains `ConfigFile` and `IdRemoved` when the file named the script, and `LinkFile` and `LinkRemoved` when the link beside it named the script or could not be read. Each pair is left out otherwise. A `false` has its reason beside it: `IdNotRemoved` (`held` when the id cannot be taken out of the text alone, for a comment beside it or a number written as `1e3`; or `write-failed` with `IdNotRemovedCode`), `LinkNotRemoved` (`not-removed`, or `not-read`) with `LinkNotRemovedReason`. Ctrl-C during the request stops it as before; once the API has answered, the project's files are still updated.
- `link` refuses (exit 1, before the login, nothing written): `<path> has a scripts section: the script is its scripts.id, and no link is written.`
- `create` and `init` are unchanged and do not write `bunny.jsonc`. `create` still prints `Linked .bunny/script.json` there, and its hint and `init`'s still name `bunny scripts link --id`, which now refuses.
- A script that the file names and that does not exist: the error gains the hint `<path> names it as scripts.id. Correct or remove it there.`
- A section with `scripts.name` and no `scripts.id` names a script to create. `deploy --force` (or `-f`) creates it with a linked pull zone, of the kind `scripts.type` says (`standalone` when left out, or `middleware`), writes its id into that `bunny.jsonc` as the first key of the section, and deploys to it. Without `--force` nothing is created and the command stops (exit 1); it never asks. With an id given or present, `name` and `type` are checked and not used.
  - Nothing is created unless the file to upload can be read and `bunny.jsonc` is writable and can take the id. A section whose opening line starts a `/* comment */` that ends on a later line cannot take it, and is refused.
  - The id is written before the upload, so a failed upload is retried on the same script. The file is written in place, through a symbolic link when it is one, whoever owns it, here or in a directory above. It is read and written as UTF-8: bytes of the file that are not valid UTF-8 are replaced.
  - A script's name is not unique: every `deploy --force` with a `name`, no `id` and no link beside the file creates another script and pull zone. Commit the file, and keep `--force` out of pipelines. A link beside the file wins over the creation: its script is deployed to, with or without `--force`.
  - During the creation and the write, the first Ctrl-C waits for them to end and prints what was created; a second one, or anything else that ends the process, can leave a script whose id is written nowhere.
  - When the API's answer to the creation is lost, a warning says a script may have been created, before the failure itself. When the id could not be written, the error gives it.
  - Under `--output json` a deploy that created its script adds `Created` (`Id`, `Name`, `Type`, `Hostname`, `ConfigFile`) to its document.
- An invalid section stops each of these commands, and `link`, when no id is typed, and `deploy` always (even when both arguments are given). With an id typed, the other commands pass over a file they cannot use and act on that script, and `link --id` links. The error lists each issue on a line (in `hint` under `--output json`).
- When the `bunny.jsonc` used is in a directory above and the script comes from it, one line on stderr names it: `Using ../bunny.jsonc (script 12345)`, or `Using ../bunny.jsonc` when the script comes from a link beside it. `deploy` reads the file whatever is typed, so from a directory below it prints the line whenever it has a script to deploy to or to create: with the id when the file names the script, with no id when the id was typed (the file typed too or not), when the script is to be created or when it comes from a link. A file above that names no script, with no id typed, gives the failure alone.
- An empty file argument (`deploy ""`, as from an unset shell variable) counts as no file, so `scripts.main` is deployed. So do `--no-file`, a bare `--file` and `--file=`.
- A `scripts.main` that names a directory, something that is not a file, a file that cannot be read, or a file that is not there, is an error that names the key (exit 1).
- `scripts`, `version` or a key inside the section written twice stops the command, even when both values are valid.
- `deploy --verbose` prints `[debug] Configuration: <path>`.

What changes for **every** project:

- `deploy`'s file is optional. Without a file and without a `scripts` section the command answers `No file to deploy.`, where the parser refused it. In a directory that is not linked it answers that no script was given, as it does with a file.
- `deploy ""` is "no file given", where it failed on reading an empty path (exit 2). The exit code is now 1.
- `--file <path>` is accepted in place of the positional, where the parser refused it; so are `--no-file`, a bare `--file` and `--file=`, which all mean "no file". It is not shown in the help: the positional is the documented form. `--file` twice is refused with exit 1; beside a positional file it crashed (exit 2).
- `File not found: 12345` gains a hint naming `--id` when the file is a whole number and no id was given.
- The nearest `bunny.jsonc`, in the working directory or above, now stops `deploy`, and `link` and every other command that needs a script unless an id is typed, when it does not parse or when it cannot be read. Who the file belongs to is not checked. Comments, trailing commas, a byte-order mark and an empty file are fine; single-quoted keys and the like are not, though `bunny apps` and `bunny sites` read such a file.
- `--force` / `-f` is a new flag of `deploy`. `deploy -f <file>` is `--force` with that file, where `-f` was an unknown argument. In a project with nothing to create it changes nothing.
- The help of `deploy` and the usage line in `bunny scripts --help` change. The description of `[id]` / `--id` is now `Edge Script ID (default: scripts.id of bunny.jsonc, else the linked script)`, that of `--link` is `Remember the picked script: as scripts.id when bunny.jsonc has a scripts section, else as a link (--no-link: do not ask)`, the description of `link` says where it refuses, and seven help examples say "the project's script" where they said "linked script".

Outside `bunny scripts`: `bunny apps deploy` and `bunny apps pull` keep a `scripts` section when they write `bunny.jsonc`. Both removed it.

`@bunny.net/config` gains `ScriptsConfigSchema`, `decodeScriptsConfig`, `recordScriptId`, `isRecordingOf`, `removeScriptId`, `isRemovalOf`, `BunnyConfigDocumentSchema`, `jsonSchemaText` and `KNOWN_VERSIONS`; the generated JSON Schema describes the `scripts` section.

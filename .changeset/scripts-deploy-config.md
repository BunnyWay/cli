---
"@bunny.net/cli": minor
"@bunny.net/config": minor
---

feat(scripts): `bunny scripts deploy` reads a `scripts` section of `bunny.jsonc`, and with `--force` creates the script it names.

```jsonc
{
  "version": "2026-05-11",
  "scripts": { "id": 12345, "main": "dist/index.js" },
}
```

With that section, `bunny scripts deploy` needs no argument: the script is `scripts.id` and the file `scripts.main`, an argument winning over each. `scripts.engine` (`kind`, `compatibilityDate`) is accepted and checked; nothing is done with it yet. The first step towards static assets for Edge Scripts.

What changes for a project **with** a `scripts` section:

- `deploy` reads nothing under `.bunny/`. A directory linked to another script is deployed to `scripts.id`. Without `scripts.id`, without `scripts.name` and without an id the command stops; it does not use the link. The other `bunny scripts` commands still follow the link.
- A section with `scripts.name` and no `scripts.id` names a script to create. `deploy --force` (or `-f`) creates it with a linked pull zone, of the kind `scripts.type` says (`standalone` when left out, or `middleware`), writes its id into that `bunny.jsonc` as the first key of the section, and deploys to it. Without `--force` nothing is created and the command stops (exit 1); it never asks. With an id given or present, `name` and `type` are checked and not used.
  - Nothing is created unless the file to upload can be read and `bunny.jsonc` is writable and can take the id. A section whose opening line starts a `/* comment */` that ends on a later line cannot take it, and is refused.
  - The id is written before the upload, so a failed upload is retried on the same script. The file is written in place, through a symbolic link when it is one, whoever owns it, here or in a directory above. It is read and written as UTF-8: bytes of the file that are not valid UTF-8 are replaced.
  - A script's name is not unique: every `deploy --force` with a `name` and no `id` creates another script and pull zone. Commit the file, and keep `--force` out of pipelines. `bunny scripts create` does not write `bunny.jsonc`.
  - During the creation and the write, the first Ctrl-C waits for them to end and prints what was created; a second one, or anything else that ends the process, can leave a script whose id is written nowhere.
  - When the API's answer to the creation is lost, a warning says a script may have been created, before the failure itself. When the id could not be written, the error gives it.
  - Under `--output json` a deploy that created its script adds `Created` (`Id`, `Name`, `Type`, `Hostname`, `ConfigFile`) to its document.
- An invalid section stops the deploy, even when both arguments are given. The error lists each issue on a line (in `hint` under `--output json`).
- When the `bunny.jsonc` used is in a directory above, one line on stderr names it, with the script when the file chose it: `Using ../bunny.jsonc (script 12345)`.
- An empty file argument (`deploy ""`, as from an unset shell variable) counts as no file, so `scripts.main` is deployed. So do `--no-file`, a bare `--file` and `--file=`.
- A `scripts.main` that names a directory, something that is not a file, a file that cannot be read, or a file that is not there, is an error that names the key (exit 1).
- `scripts`, `version` or a key inside the section written twice stops the deploy, even when both values are valid.
- `--verbose` prints `[debug] Configuration: <path>`.

What changes for **every** project:

- `deploy`'s file is optional. Without a file and without a `scripts` section the command answers `No file to deploy.`, where the parser refused it. In a directory that is not linked it answers that no script was given, as it does with a file.
- `deploy ""` is "no file given", where it failed on reading an empty path (exit 2). The exit code is now 1.
- `--file <path>` is accepted in place of the positional, where the parser refused it; so are `--no-file`, a bare `--file` and `--file=`, which all mean "no file". It is not shown in the help: the positional is the documented form. `--file` twice is refused with exit 1; beside a positional file it crashed (exit 2).
- `File not found: 12345` gains a hint naming `--id` when the file is a whole number and no id was given.
- The nearest `bunny.jsonc`, in the working directory or above, now stops `deploy` when it does not parse or when it cannot be read. Who the file belongs to is not checked. Comments, trailing commas, a byte-order mark and an empty file are fine; single-quoted keys and the like are not, though `bunny apps` and `bunny sites` read such a file.
- `--force` / `-f` is a new flag of `deploy`. `deploy -f <file>` is `--force` with that file, where `-f` was an unknown argument. In a project with nothing to create it changes nothing.
- The help of `deploy` and the usage line in `bunny scripts --help` change.

Outside `bunny scripts`: `bunny apps deploy` and `bunny apps pull` keep a `scripts` section when they write `bunny.jsonc`. Both removed it.

`@bunny.net/config` gains `ScriptsConfigSchema`, `decodeScriptsConfig`, `recordScriptId`, `isRecordingOf`, `BunnyConfigDocumentSchema`, `jsonSchemaText` and `KNOWN_VERSIONS`; the generated JSON Schema describes the `scripts` section.

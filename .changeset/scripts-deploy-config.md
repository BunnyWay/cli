---
"@bunny.net/cli": minor
"@bunny.net/config": minor
---

feat(scripts): `bunny scripts deploy` reads a `scripts` section of `bunny.jsonc`.

```jsonc
{
  "version": "2026-05-11",
  "scripts": { "id": 12345, "main": "dist/index.js" },
}
```

With that section, `bunny scripts deploy` needs no argument: the script is `scripts.id` and the file `scripts.main`, an argument winning over each. `scripts.engine` (`kind`, `compatibilityDate`) is accepted and checked; nothing is done with it yet. The first step towards static assets for Edge Scripts.

What changes for a project **with** a `scripts` section:

- `deploy` reads nothing under `.bunny/`. A directory linked to another script is deployed to `scripts.id`. Without `scripts.id` and without an id the command stops; it does not use the link. The other `bunny scripts` commands still follow the link.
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
- The help of `deploy` and the usage line in `bunny scripts --help` change.

Outside `bunny scripts`: `bunny apps deploy` and `bunny apps pull` keep a `scripts` section when they write `bunny.jsonc`. Both removed it.

`@bunny.net/config` gains `ScriptsConfigSchema`, `decodeScriptsConfig`, `BunnyConfigDocumentSchema`, `jsonSchemaText` and `KNOWN_VERSIONS`; the generated JSON Schema describes the `scripts` section.

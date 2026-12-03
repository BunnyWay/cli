---
"@bunny.net/cli": patch
---

refactor(scripts): `scripts env list` moves to the new Effect foundations. HOLD: do not release this before the recordings of the real API show that the routes it calls decode (see `packages/cli/test/snapshots/README.md`, "What is still open"). Delete this sentence when the hold is lifted: a changeset's text is copied into `CHANGELOG.md`.

Its table and its JSON document are unchanged. What changes:

- A script that does not exist is reported as `Edge Script <id> not found.`
- An ID that was given and is not a positive whole number (`0`, `-5`, `1.5`) is refused before any request.
- An answer from the API that the CLI cannot read in full (a script without a name, a field of the wrong kind) is now an error naming the operation, with exit code 1. Before, what could be read was listed, with exit code 0.
- An answer sent as JSON that does not parse is an error with exit code 1, where it was an unexpected error with exit code 2.
- When the directory is linked to the picked script, a `.bunny` that is a symbolic link out of the project is refused, and a link file that already existed with looser permissions is set to mode 600.
- Under `--output json`, an API that cannot be reached is reported as `Could not reach the bunny.net API (<request>): <code>.`
- The script is read once, not twice.

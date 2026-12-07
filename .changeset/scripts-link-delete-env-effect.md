---
"@bunny.net/cli": minor
---

feat(scripts): `scripts link`, `delete`, `env pull` and `env remove` move to the new Effect foundations.

Their flags and the writes they send are unchanged. Their JSON documents hold what they held, under PascalCase keys. What changes:

- Under `--output json` nothing is asked. `scripts link` needs `--id`, `scripts env remove` needs the name, and `scripts delete` and `scripts env remove` need `--force`; each fails with a hint naming what is missing, where a prompt opened if a terminal was there. In text mode, when the question cannot be asked and answered (no terminal, or the output piped), the same two commands refuse with their own sentence (`Deleting "<name>" needs a confirmation prompt.`). `scripts env remove --output json` without a name now fails on a script with nothing to remove too, where it exited 0.
- `scripts env remove --output json` on a script with nothing to remove prints `{ "Removed": false }`, where it printed nothing.
- `scripts link --output json` prints its document on several lines, like the other commands.
- An ID that is not a positive whole number (`0`, `-5`, `1.5`) is refused before any request. `scripts delete 0` in a linked directory deleted the linked script; it is now refused.
- `scripts env pull` refuses to write through a `.bunny` that is a symbolic link out of the project, and a file that already existed with looser permissions is set to mode 600. `scripts link` writes nothing under `.bunny`: it records in `bunny.jsonc` (see the changeset on the `scripts` section).
- A script that does not exist is reported as `Edge Script <id> not found.`
- A script the CLI cannot read in full (one the API sends without a name) is an error naming the operation, with exit code 1, and nothing is linked, written, removed or deleted. Before, the command went on with what it could read.
- An answer sent as JSON that does not parse is an error with exit code 1, where it was an unexpected error with exit code 2.
- `scripts env remove` reads the script once, not twice.

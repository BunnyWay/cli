---
"@bunny.net/cli": minor
---

feat(scripts): `scripts env set` and `scripts env push` move to the new Effect foundations.

Their flags and the writes they send are unchanged. Their JSON documents hold what they held, under PascalCase keys. What changes:

- Cancelling either picker of a push (which variables to push, which are secrets), in `scripts env push` or `scripts env set --from-file`, with Ctrl-C or Esc, prints `Cancelled.`, exits 1 and pushes nothing. Before, cancelling "Which are secrets?" pushed every chosen variable as a plain, readable variable, credentials included, and cancelling the first picker printed `Nothing pushed.` with exit code 0. Confirming an empty selection still prints `Nothing pushed.` and exits 0.
- Under `--output json`, `scripts env set` asks nothing: the name and the value are required, and a missing one fails with a hint, where a prompt opened if a terminal was there.
- An ID that is not a positive whole number (`0`, `-5`, `1.5`) is refused before any request, where it fell through to the linked script.
- A script that does not exist is reported as `Edge Script <id> not found.`
- A script or a list of secrets the CLI cannot read in full (a script or a secret the API sends without a name) is an error naming the operation, with exit code 1, and nothing is set or pushed. Before, the command went on with what it could read.
- An answer sent as JSON that does not parse is an error with exit code 1, where it was an unexpected error with exit code 2.
- Both commands read the script once, not twice.

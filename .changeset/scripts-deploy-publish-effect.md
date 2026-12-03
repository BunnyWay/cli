---
"@bunny.net/cli": minor
---

feat(scripts): `scripts deploy` and `scripts deployments publish` move to the new Effect foundations.

Their flags are unchanged, and so are the requests a successful run sends. The JSON a successful run prints holds what it held, under PascalCase keys. What changes:

- A pull zone whose hostnames cannot be read after a publish gives a warning on stderr naming the zone, where nothing was said. As before, when no address could be read the default hostname of the script's first pull zone is printed.
- `scripts deployments publish --output json` asks nothing: `--force` is required, where the confirmation opened if a terminal was there. In text mode with no terminal to answer, the refusal now reads `Publishing release <n> needs a confirmation prompt.`, with the hint to pass `--force`, and the `Can't prompt` warning that came before it is gone.
- `scripts deployments publish` stops searching for a release after fifty thousand deployments and says the search did not finish, where it read for as long as the API said there was more.
- `scripts deployments publish` with a release ID that no release can have (`0`, `-5`, `1.5`) answers `Release <n> not found for script <id>.` without reading the history first.
- A script ID that is not a positive whole number (`0`, `-5`, `1.5`) is refused before any request. `scripts deploy <file> 0` in a linked directory deployed to the linked script, and `scripts deployments publish <release> 0` published on it; both are now refused.
- A script that does not exist is reported as `Edge Script <id> not found.`
- A script the CLI cannot read in full is an error with exit code 1. `scripts deployments publish` publishes nothing then; `scripts deploy` reads the script only after the publish, so the error follows its two success lines. The same holds for the release history `scripts deployments publish` searches: one release in it that the CLI cannot read, a deleted one included, stops the search, and nothing is published.
- An upload or a publish answered with a success status and a body that is not the API's (a proxy's page, or JSON cut short) is an error with exit code 1. It reads `The API answered <operation> with HTTP 200 in a form this version of the CLI does not expect.`, and its JSON document has a `Hint` and no `Status`. A page was an error before too; JSON cut short was an unexpected error with exit code 2.
- A script or a release history sent as JSON that does not parse is an error with exit code 1 (`API returned a 200 response that is not valid JSON.`, with `Status`), where it was an unexpected error with exit code 2.
- Under `--verbose`, the source code of a script is left out of the bodies `bunny scripts` prints: the code a deploy uploads, and the code of each release in a listing, print as `[redacted]`. This goes by the property's name (`Code`): an error message the API writes itself is printed as sent.
- The link offer of `scripts deployments publish` refuses to write through a `.bunny` that is a symbolic link out of the project.

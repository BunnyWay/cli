---
"@bunny.net/cli": minor
---

feat(scripts): every JSON document `bunny scripts` prints has PascalCase keys.

**Breaking for scripts that read the JSON output.** Under `--output json`, every key a `bunny scripts` command prints starts with a capital letter, at every depth: `Id`, `Name`, `Type`, `PullZones`, `ReleasedAt`, `ForceSSL`. The rest of each key is as it was, so `forceSSL` is `ForceSSL` and `monthlyCpuTimeMs` is `MonthlyCpuTimeMs`. Values do not change: `"standalone"`, `"live"` and a variable's name are printed as before.

- The documents of `list`, `show`, `stats`, `deployments list` and `domains list` printed the API's PascalCase body before this release, so their keys are PascalCase as they were, under the names the CLI gives them.
- The documents of `create`, `init`, `link`, `delete`, `deploy`, `deployments publish`, `domains add`, `domains remove`, `domains ssl`, `env list`, `env pull`, `env set`, `env push`, `env remove` and `docs` were camelCase: `{ "id": 9001, "name": "my-script" }` is now `{ "Id": 9001, "Name": "my-script" }`.
- An error a command reports is `{ "Error": …, "Hint": …, "Status": …, "Field": …, "ValidationErrors": [{ "Field": …, "Message": … }] }`, where the keys were `error`, `hint`, `status`, `field` and `validationErrors`. Which keys are present, the exit code and the wording are unchanged.
- An error in how the command was written keeps lower-case keys, `{ "error": …, "hint": … }`: an unknown flag or subcommand, a missing argument, a value that is not a number where one is expected (`scripts show abc`, `--limit abc`), or one outside a flag's choices (`--type bogus`). It is printed by code all `bunny` commands share, before the command runs. So read `Error`, and fall back on `error`. A value the command itself refuses (`scripts show 0`, `--limit 0`) is the command's error and has `Error`.
- `.bunny/script.json` is not output: its keys (`id`, `name`, `scriptType`) are unchanged.
- The commands outside `bunny scripts` are unchanged.

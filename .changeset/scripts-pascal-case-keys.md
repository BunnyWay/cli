---
"@bunny.net/cli": minor
---

feat(scripts): every JSON document `bunny scripts` prints has PascalCase keys. Error documents keep the CLI's lower-case keys.

**Breaking for scripts that read the JSON output.** Under `--output json`, every key of the document a `bunny scripts` command prints starts with a capital letter, at every depth: `Id`, `Name`, `Type`, `PullZones`, `ReleasedAt`, `ForceSSL`. The rest of each key is as it was, so `forceSSL` is `ForceSSL` and `monthlyCpuTimeMs` is `MonthlyCpuTimeMs`. Values do not change: `"standalone"`, `"live"` and a variable's name are printed as before.

- The documents of `list`, `show`, `stats`, `deployments list` and `domains list` printed the API's PascalCase body before this release, so their keys are PascalCase as they were, under the names the CLI gives them.
- The documents of `create`, `init`, `link`, `delete`, `deploy`, `deployments publish`, `domains add`, `domains remove`, `domains ssl`, `env list`, `env pull`, `env set`, `env push` and `env remove` were camelCase: `{ "id": 9001, "name": "my-script" }` is now `{ "Id": 9001, "Name": "my-script" }`.
- `docs` printed no document before this release; the one it prints now is `{ "Url": … }`.
- **Errors do not change.** An error is printed as `{ "error": …, "hint": …, "status": …, "field": …, "validationErrors": […] }`, with the lower-case keys every `bunny` command uses, whether the command reports it or the command line could not be read.
- `.bunny/script.json` is not output: its keys (`id`, `name`, `scriptType`) are unchanged.
- The commands outside `bunny scripts` are unchanged.

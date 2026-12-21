---
"@bunny.net/cli": minor
---

`bunny scripts` commands take the script from `scripts.id` of the nearest `bunny.jsonc` when no ID is typed, and `bunny scripts deploy` uploads `scripts.main` when no file is typed. A `bunny.jsonc` that sets `scripts.id` beside a `.bunny/script.json` that names a script is refused: use one or the other. `--config <path>` (`-c`) names the configuration file to read instead of the nearest `bunny.jsonc`.

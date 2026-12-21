---
"@bunny.net/config": minor
---

`bunny.jsonc` gains an optional `scripts` block for Edge Scripts (`ScriptsConfigSchema`): `id`, `name`, `type`, `main`, `engine`, `pullZones` and `assets`. The JSON Schema checks it; the apps and sites commands keep it when they save the file.

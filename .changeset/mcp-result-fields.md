---
"@bunny.net/cli": minor
"@bunny.net/mcp": minor
---

MCP results leave out secret fields such as passwords and keys, including with `full` or when named in `fields`. Start the server with `bunny mcp --secret-fields` to allow them.

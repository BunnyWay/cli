---
"@bunny.net/cli": major
---

v1: the CLI is rebuilt, mostly generated from the bunny.net OpenAPI specs. Every operation in the core, Edge Scripting, Database, Stream and Magic Containers APIs is a command, with higher-level commands for sites, storage zones, Edge Scripts, databases, apps and sandboxes on top. The same commands are an MCP server (`bunny mcp`), and `bunny deploy` makes an account match a `bunny.jsonc`.

Breaking: `bunny.jsonc` has a new format and `.bunny/` link files are no longer read. Run `bunny migrate` in a project the previous CLI set up to move it over. Some flags are renamed (see the docs). From npm, `@bunny.net/cli` is now a JavaScript bundle that needs Node 22 or later; the `@bunny.net/cli-<platform>` packages are no longer published, and install.sh still installs a standalone binary.

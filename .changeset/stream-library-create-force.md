---
"@bunny.net/cli": patch
---

`stream libraries create` accepts `--force` (`-f`), like `storage zones create`: it skips every prompt even in a terminal, so replication, linking, saving to `.env` and adding videos happen only when their flags are passed, and the name must be given.

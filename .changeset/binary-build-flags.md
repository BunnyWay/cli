---
"@bunny.net/cli": patch
"@bunny.net/database-shell": patch
---

The standalone binaries no longer load `.env` from the current folder at startup. If you keep `BUNNYNET_API_KEY` in a project's `.env`, export it or run `bunny login`.

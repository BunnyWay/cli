---
"@bunny.net/cli": patch
---

`sites create`, `sites list` and site lookups fetch storage zones in one request instead of one per pull zone, so larger accounts no longer hit `429 Too Many Requests`.

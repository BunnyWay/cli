---
"@bunny.net/cli": minor
"@bunny.net/openapi-client": patch
---

`storage zones` handles FTP and SFTP access, which is off on new zones: `zones list --ftp`/`--sftp` filters by it, `zones update` can change it, and connection details only appear with `--connection ftp`.

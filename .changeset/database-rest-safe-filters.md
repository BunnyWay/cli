---
"@bunny.net/database-rest": patch
"@bunny.net/database-adapter": patch
"@bunny.net/database-openapi": patch
---

Fix updates and deletes that could match more rows than asked: composite primary keys, partial unique indexes, and filters with an unknown column or operator.

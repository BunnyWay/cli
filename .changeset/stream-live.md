---
"@bunny.net/cli": minor
"@bunny.net/openapi-client": minor
---

fix: verbose request and response logs now also redact secret-named query parameters and the query of non-HTTP URLs (such as SRT URLs). API errors now carry the Stream API's own reasons (the `data` list under a generic "Invalid request", and short `text/plain` 4xx bodies) instead of a generic message.

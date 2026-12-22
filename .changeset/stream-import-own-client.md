---
"@bunny.net/stream-import": minor
---

Stop a second import from duplicating new videos, stop a fresh import from showing as failed, and drop the `@bunny.net/openapi-client` dependency in favour of an exported `createStreamClient` (clients made with `@bunny.net/openapi-client` still work).

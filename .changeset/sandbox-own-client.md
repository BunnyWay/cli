---
"@bunny.net/sandbox": patch
---

Drop the `@bunny.net/openapi-client` dependency. API failures are now a `SandboxError`, and debug lines no longer include request or response bodies.

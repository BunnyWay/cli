---
"@bunny.net/stream-import": minor
"@bunny.net/stream-import-vimeo": minor
---

Adapters can send their requests with a `fetch` the host gives them, and run without Node through the new `@bunny.net/stream-import/source` entry; the Vimeo adapter does both. A listing can also carry the source's own video order (`order`), which the Vimeo adapter fills in.

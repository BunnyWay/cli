---
"@bunny.net/cli": minor
---

feat(scripts): `scripts docs` moves to the new Effect foundations. With it every command of `bunny scripts` is on them.

It opens the same page and prints the same line. What changes:

- **`--output json` prints a document**, `{ "url": "https://bunny.net/docs/scripting" }`, where it printed none. The browser is opened all the same.
- **The browser opener no longer receives the CLI's credentials**: `BUNNYNET_API_KEY`, `BUNNYNET_API_URL` and `BUNNY_API_KEY` are removed from its environment, as for `create` and `init`. Everything else is passed on.
- When the system's opener (`open` on macOS, `xdg-open` on Linux) is not on `PATH`, `--output json` reports `An unexpected error occurred (Error).` where it quoted the system's `Executable not found in $PATH: …`; `--verbose` prints the reason on stderr. The exit code is 2 as before, and the output without `--output json` is unchanged.

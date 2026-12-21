# Known gaps

What isn't done yet, on purpose. Each is fine for now; pick one up if it's in your way. Larger design follow-ups are under "Next" in [architecture.md](architecture.md#next), and each product's own gaps close its section of [products.md](products.md).

If you close one, delete its line here in the same pull request.

## Coverage

- **Five specs, and a fragment.** Core, Compute (Edge Scripts), Database, Stream and Magic Containers are generated; Edge Storage's file API is reached through the `Files` port (`storage files`, `sites`). Stream Live isn't in Stream's public spec yet: `specs/stream-live.json` is the v0.x CLI's hand-cut copy of the preview spec (marked `handCut` in `SPECS`, skipped by `--fetch`), so `stream live` is generated from it until the Stream team publishes it.
- **No "current user" read for `whoami`.** It identifies the key through `api-keys list` (its id and roles), so it can't show a name or email as the v0.x CLI does.
- **Views cover a few models** (pull zone, DNS zone, DNS record, storage zone, video library, video, collection). Other responses are only stripped of empties.

## Magic Containers

- No `docker login` for registries other than bunny.net's own.
- Probes, volumes and extra endpoints can't be declared in `bunny.jsonc` yet (the app keeps them on the account).
- Lists page with the API's own `--limit` and `--next-cursor`, not `--all`.
- `GetApplicationBySlug` is hidden until its Effect client has it.

## Sites

`create`, `status`, `list`, `deploy` (with `--build`), `build`, `delete`, `deployments list|publish|delete|prune`, `domains add|remove|list` and `ci init` work. Not yet: offering a Bunny DNS record for a domain whose zone is on bunny.net, pruning old deploys after each deploy, `sites link|unlink` (bunny.jsonc does it), importing an existing pull zone as a site, and `bunny.jsonc` naming a site's build command or directory. See "The hardest case: sites" in [products.md](products.md#the-hardest-case-sites).

## Edge Scripts

`scripts init` (with `--domain`), `deploy`, `env pull|push|set|remove|list` and `domains add|remove|list` match the v0.x CLI, with breaking flag changes: `--repo` for `--template-repo`, `--no-git`, `--install`, `--create` for `--deploy`, `--script` for `--id` once a name comes first, no `.bunny/script.json`, and no `env set --from-file` (that's `env push`). Not yet: opening the new script in a browser after init.

## The CLI itself

- **Completions are Effect's.** `bunny --completions <shell>` prints a static script for the whole command tree (about 1 MB for bash and zsh, more for fish), so write it to a file once rather than evaluating it in every shell. There's no `bunny completion` command, no detection of your shell, and no hint after login.
- **Bodies.** Nested body fields only go through `--body` JSON. No per-field flags for arrays or objects.
- **Binary responses** (invoice PDFs) are returned as decoded values, not written to a file.
- **Search is keyword matching** with a small synonym list. Fine at this size; with every spec it may want embeddings.

## MCP

- **Remote auth** is a raw API key header. A shared deployment would want OAuth, or at least scoped keys.
- **The Edge Script server hasn't been deployed.** It has run under Deno locally, including calls to api.bunny.net.

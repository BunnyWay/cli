# @bunny.net/config

Everything that belongs to `bunny.jsonc` itself, as opposed to the deploy engine in `@bunny.net/domain`:

- parsing with comments, and `bunny.schema.json`, generated from the IR's deploy blocks (`"$schema"` in a project points at it)
- environments, and the rule that an environment never inherits an id
- the env file, `${NAME}` substitution, and refusing secret values written into the file
- reading `entry` files and default names
- links: `linkedIds` (the default id for an action left without one) and `linkEntry` (a new link, starting the file if there's none). Sections without a deploy block (`sites`) only hold ids
- writing new ids back (`safe-write.ts`: atomic, never through a symlink out of the project, `0600` for a new `.env`; the CLI also writes downloads through it, text or bytes, making parent folders)

It hands the engine `Declaration`s. See "Deploy" in [docs/architecture.md](../../docs/architecture.md#deploy), the [deploy reference](../../docs/reference/deploy.md) and [`examples/deploy`](../../examples/deploy/bunny.jsonc).

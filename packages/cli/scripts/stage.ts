/**
 * Lay out the npm package a release publishes, from what `build.ts` made:
 *
 *   node packages/cli/scripts/stage.ts
 *
 * `dist/npm/cli` is `@bunny.net/cli`, the `bunny` command: the wrapper
 * (`bin/bunny.cjs`) and the bundle (`dist/bunny.mjs`), which it runs on
 * Node 22 or later. Everything is bundled, so it has no dependencies.
 * Standalone binaries aren't published to npm; they're release assets, for
 * install.sh.
 *
 * It takes the version in `packages/cli/package.json`, which changesets sets.
 * The workspace manifest stays private, so the TypeScript sources it points
 * at can't be published by mistake; only this can. Run `npm pack` (or
 * `npm publish`) inside it.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(cli, "dist");
const out = join(dist, "npm", "cli");

const manifest = JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as {
  readonly version: string;
  readonly description: string;
};

const bundle = join(dist, "bunny.mjs");
if (!existsSync(bundle)) {
  console.error("No dist/bunny.mjs. Run `pnpm build:cli` first.");
  process.exit(1);
}
rmSync(join(dist, "npm"), { recursive: true, force: true });
mkdirSync(join(out, "bin"), { recursive: true });
mkdirSync(join(out, "dist"), { recursive: true });

copyFileSync(join(cli, "bin", "bunny.cjs"), join(out, "bin", "bunny.cjs"));
chmodSync(join(out, "bin", "bunny.cjs"), 0o755);
copyFileSync(bundle, join(out, "dist", "bunny.mjs"));

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

writeFileSync(
  join(out, "package.json"),
  json({
    name: "@bunny.net/cli",
    version: manifest.version,
    description: manifest.description,
    license: "MIT",
    homepage: "https://docs.bunny.net",
    // npm's provenance checks this against the repository the release workflow runs in.
    repository: { type: "git", url: `git+https://github.com/${process.env.GITHUB_REPOSITORY ?? "BunnyWay/cli"}.git` },
    bin: { bunny: "bin/bunny.cjs" },
    files: ["bin", "dist"],
    engines: { node: ">=22" },
    publishConfig: { access: "public" },
  }),
);

writeFileSync(
  join(out, "README.md"),
  [
    "# @bunny.net/cli",
    "",
    "The `bunny` command for [bunny.net](https://bunny.net): every API operation as a command, an MCP server, and `bunny deploy`.",
    "",
    "```sh",
    "npm install -g @bunny.net/cli",
    "bunny login",
    "bunny --help",
    "```",
    "",
    "It needs Node 22 or later. Without Node, install the standalone binary instead:",
    "",
    "```sh",
    "curl -fsSL https://cli.bunny.net/install.sh | sh",
    "```",
    "",
  ].join("\n"),
);

console.log(`Staged @bunny.net/cli@${manifest.version} in ${out}`);

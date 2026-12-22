/**
 * Build the CLI for release. Run with bun, the build tool here:
 *
 *   bun packages/cli/scripts/build.ts                       # dist/bunny.mjs, one file for Node 22 and later
 *   bun packages/cli/scripts/build.ts --compile [bun-linux-x64] [--compile ...]
 *                                                           # also dist/binaries/<target>/bunny, standalone
 *                                                           # (this machine's target when none is given)
 *   bun packages/cli/scripts/build.ts --skip-bundle --compile bun-linux-arm64
 *                                                           # a binary from the dist/bunny.mjs already there
 *
 * Targets are bun's (`bun-darwin-arm64`, `bun-linux-x64-musl-baseline`, ...);
 * the `cli-binaries` job in .github/workflows/release.yml lists the ones a
 * release ships.
 *
 * The workspace packages export TypeScript, so the bundle is what makes the
 * CLI installable: every dependency (Effect, the generated clients, the IR)
 * in one ES module with no imports outside Node's own. Binaries are compiled
 * from that bundle, so a binary and the npm package run the same code.
 * `stage.ts` then lays the bundle out as the npm package.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Only what this script uses of bun's bundler, so `tsc` (Node types only) checks the file.
interface BunPlugin {
  readonly name: string;
  setup(build: {
    onResolve(
      options: { readonly filter: RegExp },
      callback: (args: {
        readonly path: string;
        readonly importer: string;
      }) => { readonly path: string; readonly namespace?: string } | undefined,
    ): void;
    onLoad(
      options: { readonly filter: RegExp; readonly namespace: string },
      callback: (args: { readonly path: string }) => { readonly contents: string; readonly loader: "js" },
    ): void;
  }): void;
}
declare const Bun: {
  build(options: {
    readonly entrypoints: ReadonlyArray<string>;
    readonly outdir: string;
    readonly naming: string;
    readonly target: "node";
    readonly format: "esm";
    readonly minify: boolean;
    readonly sourcemap: "none" | "linked";
    readonly plugins: ReadonlyArray<BunPlugin>;
  }): Promise<{ readonly success: boolean; readonly logs: ReadonlyArray<unknown> }>;
  resolveSync(specifier: string, from: string): string;
};

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(cli, "dist");

/**
 * jsonc-parser's `main` is a UMD build whose `require("./impl/...")` a bundle
 * can't follow; its ES build (`module`) bundles cleanly.
 */
const jsoncEsm: BunPlugin = {
  name: "jsonc-parser-esm",
  setup(build) {
    build.onResolve({ filter: /^jsonc-parser$/ }, (args) => {
      const main = Bun.resolveSync("jsonc-parser/package.json", args.importer);
      const manifest = JSON.parse(readFileSync(main, "utf8")) as { readonly module: string };
      return { path: join(dirname(main), manifest.module) };
    });
  },
};

/**
 * ssh2 (sandbox's live adapter) tries two native add-ons inside a `try`
 * (`cpu-features`, and its own `sshcrypto.node`) and falls back to pure
 * JavaScript without them. A bundle can't carry a `.node` file, so each
 * resolves to a stub that throws, and ssh2 takes its fallback.
 */
const optionalNative: BunPlugin = {
  name: "optional-native",
  setup(build) {
    build.onResolve({ filter: /^cpu-features$|sshcrypto\.node$/ }, (args) => ({
      path: args.path,
      namespace: "optional-native",
    }));
    build.onLoad({ filter: /.*/, namespace: "optional-native" }, (args) => ({
      contents: `throw new Error(${JSON.stringify(`${args.path} is left out of the bundle`)});`,
      loader: "js",
    }));
  },
};

/** `db studio`'s web client, embedded gzipped where the studio would read it from disk. Run `pnpm build:studio` first. */
const studioClient: BunPlugin = {
  name: "studio-client",
  setup(build) {
    build.onResolve({ filter: /^\.\/assets\.ts$/ }, (args) =>
      args.importer.includes("database-studio") ? { path: args.path, namespace: "studio-client" } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "studio-client" }, () => {
      const client = join(cli, "../database-studio/dist/client");
      if (!existsSync(join(client, "index.html"))) {
        throw new Error("The studio's client isn't built. Run `pnpm build:studio` first.");
      }
      const files = {
        "/index.html": ["index.html", "text/html; charset=utf-8"],
        "/assets/index.js": ["assets/index.js", "text/javascript; charset=utf-8"],
        "/assets/index.css": ["assets/index.css", "text/css; charset=utf-8"],
      };
      const embedded = Object.fromEntries(
        Object.entries(files).map(([path, [file, type]]) => [
          path,
          { type, gzip: gzipSync(readFileSync(join(client, file as string)), { level: 9 }).toString("base64") },
        ]),
      );
      return {
        contents: `import { gunzipSync } from "node:zlib";
const files = ${JSON.stringify(embedded)};
export const readAsset = async (path) => {
  const found = Object.hasOwn(files, path) ? files[path] : undefined;
  return found && { type: found.type, body: gunzipSync(Buffer.from(found.gzip, "base64")) };
};`,
        loader: "js",
      };
    });
  },
};

const bundle = async () => {
  rmSync(join(dist, "bunny.mjs"), { force: true });
  const result = await Bun.build({
    entrypoints: [join(cli, "src/bin.ts")],
    outdir: dist,
    naming: "bunny.mjs",
    target: "node",
    format: "esm",
    minify: true,
    sourcemap: "none",
    plugins: [jsoncEsm, optionalNative, studioClient],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  const out = join(dist, "bunny.mjs");
  const code = readFileSync(out, "utf8").replace(/^#!.*\n/, "");
  writeFileSync(out, `#!/usr/bin/env node\n${code}`);
  chmodSync(out, 0o755);
  console.log(`Bundled ${out} (${(code.length / 1e6).toFixed(2)} MB)`);
};

/** Compile the bundle into a standalone binary for one bun target. */
const compile = (target: string) => {
  const outfile = join(dist, "binaries", target, target.includes("windows") ? "bunny.exe" : "bunny");
  mkdirSync(dirname(outfile), { recursive: true });
  const built = spawnSync(
    "bun",
    [
      "build",
      join(dist, "bunny.mjs"),
      "--compile",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--minify",
      `--target=${target}`,
      "--outfile",
      outfile,
    ],
    { stdio: "inherit" },
  );
  if (built.status !== 0) process.exit(built.status ?? 1);
  console.log(`Compiled ${outfile}`);
};

const args = process.argv.slice(2);
/** This machine's target, for a `--compile` without one. */
const host = `bun-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
// A release builds the bundle once and compiles each binary from it, on its own runner.
if (!args.includes("--skip-bundle")) await bundle();
for (let i = 0; i < args.length; i++) {
  if (args[i] !== "--compile") continue;
  const next = args[i + 1];
  compile(next && !next.startsWith("--") ? (args[++i] as string) : host);
}

/** `sites build`: the released CLI's framework presets, detecting one, and the command it runs. */
import { Schema } from "effect";
import type { SitesBuildFramework } from "../../generated/inputs.ts";

/** What a framework builds with, where it writes, and what its CI job sets up. The released CLI's presets. */
export interface Framework {
  readonly id: string;
  readonly label: string;
  /** Where the build writes, relative to the project: what to deploy. */
  readonly dir: string;
  readonly toolchain: "js" | "ruby" | "hugo" | "python" | "zola" | "dotnet" | "none";
  /** Its own build command. A JavaScript one without runs the package.json `build` script. */
  readonly build?: string;
  /** Client-side routing: unknown paths get index.html. */
  readonly spa?: boolean;
}

/**
 * Every framework the overlay's `--framework` names (`SitesBuildFramework`),
 * so one added there doesn't compile until it says how it builds. `static`
 * is last: it's what nothing detected means.
 */
const PRESETS: { readonly [Id in SitesBuildFramework]: Omit<Framework, "id"> } = {
  analog: { label: "Analog", dir: "dist/analog/public", toolchain: "js" },
  angular: { label: "Angular", dir: "dist", toolchain: "js", spa: true },
  astro: { label: "Astro", dir: "dist", toolchain: "js" },
  brunch: { label: "Brunch", dir: "public", toolchain: "js", build: "brunch build --production" },
  docusaurus: { label: "Docusaurus", dir: "build", toolchain: "js" },
  elderjs: { label: "Elder.js", dir: "public", toolchain: "js" },
  eleventy: { label: "Eleventy", dir: "_site", toolchain: "js" },
  ember: { label: "Ember", dir: "dist", toolchain: "js", spa: true },
  gatsby: { label: "Gatsby", dir: "public", toolchain: "js" },
  gridsome: { label: "Gridsome", dir: "dist", toolchain: "js" },
  hexo: { label: "Hexo", dir: "public", toolchain: "js", build: "hexo generate" },
  next: { label: "Next.js (static export)", dir: "out", toolchain: "js" },
  nuxt: { label: "Nuxt (static generate)", dir: ".output/public", toolchain: "js", build: "nuxt generate" },
  preact: { label: "Preact (preact-cli)", dir: "build", toolchain: "js", spa: true },
  qwik: { label: "Qwik (static adapter)", dir: "dist", toolchain: "js" },
  react: { label: "React (Create React App)", dir: "build", toolchain: "js", spa: true },
  "react-router": { label: "React Router", dir: "build/client", toolchain: "js", spa: true },
  solidstart: { label: "SolidStart (static preset)", dir: ".output/public", toolchain: "js" },
  sveltekit: { label: "SvelteKit (adapter-static)", dir: "build", toolchain: "js" },
  vite: { label: "Vite", dir: "dist", toolchain: "js", spa: true },
  vitepress: { label: "VitePress", dir: ".vitepress/dist", toolchain: "js" },
  vue: { label: "Vue (Vue CLI)", dir: "dist", toolchain: "js", spa: true },
  jekyll: { label: "Jekyll", dir: "_site", toolchain: "ruby", build: "bundle exec jekyll build" },
  hugo: { label: "Hugo", dir: "public", toolchain: "hugo", build: "hugo --minify" },
  mkdocs: { label: "MkDocs", dir: "site", toolchain: "python", build: "mkdocs build" },
  pelican: { label: "Pelican", dir: "output", toolchain: "python", build: "pelican content" },
  sphinx: { label: "Sphinx", dir: "_build/html", toolchain: "python", build: "sphinx-build -b html . _build/html" },
  zola: { label: "Zola", dir: "public", toolchain: "zola", build: "zola build" },
  blazor: {
    label: "Blazor WebAssembly",
    dir: "bin/publish/wwwroot",
    toolchain: "dotnet",
    build: "dotnet publish -c Release -o bin/publish",
    spa: true,
  },
  static: { label: "Static HTML (no build step)", dir: ".", toolchain: "none" },
};

export const FRAMEWORKS: ReadonlyArray<Framework> = Object.entries(PRESETS).map(([id, preset]) => ({ id, ...preset }));

/** A JavaScript project's framework by the package it depends on, most specific first (meta-frameworks before vite). */
export const JS_DETECTORS: ReadonlyArray<readonly [dependency: string, framework: string]> = [
  ["@analogjs/platform", "analog"],
  ["astro", "astro"],
  ["@react-router/dev", "react-router"],
  ["@sveltejs/kit", "sveltekit"],
  ["@solidjs/start", "solidstart"],
  ["@builder.io/qwik", "qwik"],
  ["gatsby", "gatsby"],
  ["gridsome", "gridsome"],
  ["nuxt", "nuxt"],
  ["next", "next"],
  ["vitepress", "vitepress"],
  ["@docusaurus/core", "docusaurus"],
  ["@11ty/eleventy", "eleventy"],
  ["@elderjs/elderjs", "elderjs"],
  ["hexo", "hexo"],
  ["ember-cli", "ember"],
  ["@angular/cli", "angular"],
  ["@vue/cli-service", "vue"],
  ["preact-cli", "preact"],
  ["react-scripts", "react"],
  ["brunch", "brunch"],
  ["vite", "vite"],
];

/** Other frameworks by the files at the project's root: every name listed must be there. In order. */
export const FILE_DETECTORS: ReadonlyArray<readonly [files: ReadonlyArray<string>, framework: string]> = [
  [["_config.yml"], "jekyll"],
  [["mkdocs.yml"], "mkdocs"],
  [["pelicanconf.py"], "pelican"],
  [["conf.py"], "sphinx"],
  // Zola and Hugo both use config.toml; Zola's templates/ tells them apart.
  [["config.toml", "templates"], "zola"],
  [["hugo.toml"], "hugo"],
  [["hugo.yaml"], "hugo"],
  [["config.toml", "content"], "hugo"],
];

export type PackageManager = "bun" | "pnpm" | "yarn" | "npm";

/** The package manager a lockfile names, first match wins; npm without one. */
export const LOCKFILE_MANAGERS: ReadonlyArray<readonly [file: string, manager: PackageManager]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
];

/** How each package manager runs a binary the project installed, never fetching one. */
const PM_EXEC: Readonly<Record<PackageManager, ReadonlyArray<string>>> = {
  bun: ["bun", "run"],
  pnpm: ["pnpm", "exec"],
  yarn: ["yarn"],
  npm: ["npx", "--no-install"],
};

/** What a project root shows detection: its entries, its package.json, and its Gemfile and .csproj texts. */
export interface ProjectSnapshot {
  readonly entries: ReadonlyArray<string>;
  readonly packageJson?: {
    readonly dependencies?: unknown;
    readonly devDependencies?: unknown;
    readonly scripts?: unknown;
  };
  readonly gemfile?: string;
  readonly csprojs?: ReadonlyArray<string>;
}

const findFramework = (id: string) => FRAMEWORKS.find((framework) => framework.id === id);

/** The project's framework, as the released CLI detects it; none when nothing matches. */
export const detectFramework = (project: ProjectSnapshot): Framework | undefined => {
  const deps = {
    ...(project.packageJson?.dependencies as Record<string, unknown> | undefined),
    ...(project.packageJson?.devDependencies as Record<string, unknown> | undefined),
  };
  const js = JS_DETECTORS.find(([dependency]) => deps[dependency] !== undefined);
  if (js) return findFramework(js[1]);
  if (project.csprojs?.some((text) => text.includes("Microsoft.NET.Sdk.BlazorWebAssembly")))
    return findFramework("blazor");
  if (project.gemfile?.includes("jekyll")) return findFramework("jekyll");
  const has = new Set(project.entries);
  const byFiles = FILE_DETECTORS.find(([files]) => files.every((file) => has.has(file)));
  return byFiles ? findFramework(byFiles[1]) : undefined;
};

export const detectPackageManager = (entries: ReadonlyArray<string>): PackageManager =>
  LOCKFILE_MANAGERS.find(([file]) => entries.includes(file))?.[1] ?? "npm";

/** A build to run: a program and its arguments, as a person would type them. */
export interface BuildCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/**
 * The build a framework runs: a JavaScript one's own command through the
 * package manager's runner, else its `build` script; another its own
 * command. None for plain static files.
 */
export const frameworkBuild = (framework: Framework, manager: PackageManager): BuildCommand | undefined => {
  if (framework.toolchain === "none") return undefined;
  const words = framework.build?.split(" ");
  if (framework.toolchain === "js") {
    const [command, ...args] = words ? [...PM_EXEC[manager], ...words] : [manager, "run", "build"];
    return command ? { command, args } : undefined;
  }
  const [command, ...args] = words ?? [];
  return command ? { command, args } : undefined;
};

/** A command given by hand runs in a shell, as the released CLI's does. */
export const shellBuild = (line: string): BuildCommand => ({ command: "sh", args: ["-c", line] });

/** What `sites build` ran. */
export const SiteBuild = Schema.Struct({
  /** The framework detected or named; none for a command given by hand with nothing detected. */
  framework: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String })),
  command: Schema.String,
  /** Where it wrote, when the framework fixes it: what `sites deploy` takes. */
  dir: Schema.NullOr(Schema.String),
});
export type SiteBuild = typeof SiteBuild.Type;

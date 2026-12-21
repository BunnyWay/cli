/** `sites ci init`: the GitHub Actions workflow that deploys a site. */
import { Schema } from "effect";
import { type Framework, frameworkBuild, type PackageManager } from "./builds.ts";
import { SiteRef } from "./site.ts";

/** Where `sites ci init` writes the workflow. */
export const WORKFLOW_PATH = ".github/workflows/bunny-sites.yml";

/** The GitHub Action that deploys a site (it runs the released CLI). */
export const DEPLOY_SITE_ACTION = "BunnyWay/actions/deploy-site@deploy-site_0.1.2";

/** A JavaScript job's setup and install, per package manager. */
export const JS_SETUP: Readonly<Record<PackageManager, ReadonlyArray<string>>> = {
  bun: ["- uses: oven-sh/setup-bun@v2", "- run: bun install --frozen-lockfile"],
  pnpm: [
    "- uses: pnpm/action-setup@v6",
    "- uses: actions/setup-node@v7",
    "  with:",
    '    node-version: "lts/*"',
    "    cache: pnpm",
    "- run: pnpm install --frozen-lockfile",
  ],
  yarn: [
    "- uses: actions/setup-node@v7",
    "  with:",
    '    node-version: "lts/*"',
    "    cache: yarn",
    "- run: yarn install --frozen-lockfile",
  ],
  npm: ["- uses: actions/setup-node@v7", "  with:", '    node-version: "lts/*"', "    cache: npm", "- run: npm ci"],
};

/** Every other toolchain's setup, before its build command. */
export const TOOLCHAIN_SETUP: Readonly<Record<Exclude<Framework["toolchain"], "js" | "none">, ReadonlyArray<string>>> =
  {
    ruby: ["- uses: ruby/setup-ruby@v1", "  with:", '    ruby-version: "3.3"', "    bundler-cache: true"],
    hugo: ["- uses: peaceiris/actions-hugo@v3", "  with:", '    hugo-version: "latest"', "    extended: true"],
    python: [
      "- uses: actions/setup-python@v7",
      "  with:",
      '    python-version: "3.x"',
      "- run: pip install -r requirements.txt",
    ],
    zola: ["- uses: taiki-e/install-action@v2", "  with:", "    tool: zola"],
    dotnet: ["- uses: actions/setup-dotnet@v6", "  with:", '    dotnet-version: "10.0.x"'],
  };

const quoted = (value: string) => JSON.stringify(value);

/**
 * The GitHub Actions workflow that deploys a site on every push to `branch`
 * (and on demand), through the deploy-site action: the framework's setup
 * and build, then the deploy. Every interpolated value is a quoted scalar.
 */
export const siteWorkflow = (options: {
  readonly site: string;
  readonly framework: Framework;
  readonly manager: PackageManager;
  readonly branch: string;
  readonly dir?: string;
}) => {
  const { framework, manager } = options;
  const build = frameworkBuild(framework, manager);
  const run = build ? [`- run: ${[build.command, ...build.args].join(" ")}`] : [];
  const steps =
    framework.toolchain === "js"
      ? [...JS_SETUP[manager], ...run]
      : framework.toolchain === "none"
        ? ["# No build step: static files deploy as they are."]
        : [...TOOLCHAIN_SETUP[framework.toolchain], ...run];
  const indent = (lines: ReadonlyArray<string>) => lines.map((line) => `      ${line}`);

  return `${[
    "name: Deploy site",
    "on:",
    "  push:",
    `    branches: [${quoted(options.branch)}]`,
    "  workflow_dispatch:",
    "",
    "# Deploys run one at a time; cancelling one mid-upload would leave half a deploy behind.",
    "concurrency:",
    "  group: bunny-sites",
    "  cancel-in-progress: false",
    "",
    "jobs:",
    "  deploy:",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: read",
    "      deployments: write",
    "    steps:",
    "      - uses: actions/checkout@v7",
    "",
    ...indent(steps),
    "",
    `      - uses: ${DEPLOY_SITE_ACTION}`,
    "        with:",
    `          site: ${quoted(options.site)}`,
    `          directory: ${quoted(options.dir ?? framework.dir)}`,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a template
    "          api_key: ${{ secrets.BUNNYNET_API_KEY }}",
  ].join("\n")}\n`;
};

/** What `sites ci init` wrote. */
export const SiteWorkflow = Schema.Struct({
  site: SiteRef,
  path: Schema.String,
  framework: Schema.String,
  packageManager: Schema.String,
  directory: Schema.String,
  next: Schema.Array(Schema.String),
});
export type SiteWorkflow = typeof SiteWorkflow.Type;

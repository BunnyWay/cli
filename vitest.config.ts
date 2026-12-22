import { configDefaults, defineConfig } from "vitest/config";

// Agent worktrees under .claude/ hold copies that aren't ours.
const exclude = [...configDefaults.exclude, ".claude/**"];

// `pnpm test` runs the CLI's tests, `pnpm test:libs` the libraries'.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "cli",
          include: [
            "generator/**/*.test.ts",
            "scripts/**/*.test.ts",
            "apps/**/*.test.ts",
            ...["ir", "catalogue", "domain", "config", "mcp", "cli"].map((name) => `packages/${name}/**/*.test.ts`),
          ],
          exclude,
        },
      },
      {
        // openapi-client and stream-import still run theirs with `bun test`.
        resolve: { tsconfigPaths: true },
        test: {
          name: "libs",
          include: ["packages/{database-*,framework-detector,sandbox}/**/*.test.ts", "templates/**/*.test.ts"],
          exclude,
        },
      },
    ],
  },
});

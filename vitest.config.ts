import { configDefaults, defineConfig } from "vitest/config";

// The CLI's tests. The libraries beside it run theirs with `bun test` (pnpm test:libs),
// and agent worktrees under .claude/ hold copies that aren't ours.
export default defineConfig({
  test: {
    include: [
      "generator/**/*.test.ts",
      "scripts/**/*.test.ts",
      "apps/**/*.test.ts",
      ...["ir", "catalogue", "domain", "config", "mcp", "cli"].map((name) => `packages/${name}/**/*.test.ts`),
    ],
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
});

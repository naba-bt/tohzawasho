import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    // The real-Postgres suites run in parallel, one throwaway database each, so a test or a teardown that
    // takes milliseconds alone can take seconds on a loaded machine. A hang still fails, only later.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ["**/*.test.ts"],
    // Keep Vitest's defaults (they skip every node_modules) and also skip build
    // output and Claude Code worktrees under .claude/, which have their own copies.
    exclude: [...configDefaults.exclude, ".next/**", ".claude/**"],
  },
});

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    // Keep Vitest's defaults (they skip every node_modules) and also skip build
    // output and Claude Code worktrees under .claude/, which have their own copies.
    exclude: [...configDefaults.exclude, ".next/**", ".claude/**"],
  },
});

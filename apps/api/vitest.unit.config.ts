import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@ftops/webhooks": resolve(__dirname, "../../packages/webhooks/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/unit/**/*.test.ts"],
    // Some unit fixtures start Miniflare and apply every D1 migration.
    // Match the integration suite's bounded budget on shared runners.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});

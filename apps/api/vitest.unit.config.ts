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
    // Several unit suites start Miniflare and apply the full migration history.
    // Use the same startup budget as integration tests on shared runners.
    testTimeout: 30_000,
    include: ["test/unit/**/*.test.ts"],
  },
});

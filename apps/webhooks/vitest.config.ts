import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@ftops/webhooks": resolve(
        __dirname,
        "../../packages/webhooks/src/index.ts",
      ),
    },
  },
  test: {
    environment: "node",
    // Ingress integration tests start Miniflare and apply the full migration history.
    testTimeout: 30_000,
    include: ["test/**/*.test.ts"],
  },
});

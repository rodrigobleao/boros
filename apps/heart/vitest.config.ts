import { defineConfig } from "vitest/config";

/**
 * The heart's unit and integration tests. The timeouts and the worker cap live here, not in the `test` scripts, so
 * that every way of running them (`pnpm test`, `test:unit`, `test:heart`, `exec vitest run`) gets the same ones.
 */
export default defineConfig({
  test: {
    globalSetup: ["./test/temp-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    maxWorkers: 4,
  },
});

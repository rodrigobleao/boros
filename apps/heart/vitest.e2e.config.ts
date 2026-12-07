import { defineConfig } from "vitest/config";

/**
 * The end-to-end suite of the main path, apart from the unit tests: its files end in `.e2e.ts`, which the default
 * configuration does not pick up. The timeout is generous so that a step's own, which names the step, comes first.
 */
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    globalSetup: ["./test/temp-setup.ts"],
    testTimeout: 240_000,
    hookTimeout: 60_000,
  },
});

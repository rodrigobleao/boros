import { defineConfig } from "vitest/config";

/**
 * How long a test, or what prepares one, may take. Many tests run a real git or start programs, and a
 * loaded machine takes seconds for what an idle one does at once: this ends a test that hangs, and
 * no test that is only slow. A file sets a limit of its own only when it needs more.
 */
const TEST_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    include: ["packages/**/src/**/*.test.ts", "tools/*/src/**/*.test.ts"],
    setupFiles: process.env["BOROS_MUTATION_SEED"] === undefined ? [] : ["./vitest.seed.ts"],
    testTimeout: TEST_TIMEOUT_MS,
    hookTimeout: TEST_TIMEOUT_MS,
    allowOnly: false,
  },
});

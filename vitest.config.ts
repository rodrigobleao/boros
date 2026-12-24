import { defineConfig } from "vitest/config";

const TIME_LIMIT_ENDING_ONLY_HUNG_TESTS_MS = 30_000;

export default defineConfig({
  test: {
    include: ["packages/**/src/**/*.test.ts", "tools/*/src/**/*.test.ts"],
    testTimeout: TIME_LIMIT_ENDING_ONLY_HUNG_TESTS_MS,
    hookTimeout: TIME_LIMIT_ENDING_ONLY_HUNG_TESTS_MS,
    allowOnly: false,
  },
});

import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { SKIP_MESSAGE, TOKEN_VAR } from "./target";

/**
 * The GitHub contract suite (HEART-154): its files end in `.contract.ts`, which the unit configuration never picks up.
 * It reaches GitHub, so it runs only on schedule (.github/workflows/github-contract.yml) or by hand.
 */
// Said by the runner itself: a skipped file's own output is not shown.
if (!process.env[TOKEN_VAR]?.trim()) console.warn(SKIP_MESSAGE);

export default defineConfig({
  root: join(import.meta.dirname, "../.."),
  test: {
    include: ["test/contract/**/*.contract.ts"],
    globalSetup: ["./test/temp-setup.ts"],
    testTimeout: 300_000,
    hookTimeout: 60_000,
  },
});

import { join } from "node:path";
import { defineConfig } from "vitest/config";

/** The crash-only suite (HEART-94): each test SIGKILLs a heart running in its own process. */
export default defineConfig({
  root: join(import.meta.dirname, "../.."),
  test: {
    include: ["test/crash/**/*.crash.ts"],
    globalSetup: ["./test/temp-setup.ts"],
    testTimeout: 240_000,
    hookTimeout: 60_000,
  },
});

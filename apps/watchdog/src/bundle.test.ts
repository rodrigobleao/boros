import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./test-support";

const bundleScript = join(import.meta.dirname, "../scripts/bundle.mjs");

describe("the bundled copy", () => {
  it("runs on its own, outside the boros checkout", () => {
    // A folder outside the repository: no node_modules to fall back on, as when the checkout is broken or missing.
    const out = join(tempDir("bundle"), "watchdog.cjs");
    execFileSync(process.execPath, [bundleScript, out]);
    expect(existsSync(out)).toBe(true);
    expect(execFileSync(process.execPath, [out, "--check"], { encoding: "utf8" })).toBe("watchdog ok\n");
  });

  it("contains no zod: @boros/shared is used for types only", () => {
    const out = join(tempDir("bundle"), "watchdog.cjs");
    execFileSync(process.execPath, [bundleScript, out]);
    expect(readFileSync(out, "utf8")).not.toMatch(/node_modules\/zod/);
  });
});

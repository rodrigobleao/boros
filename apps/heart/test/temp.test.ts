import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeLater, removeTempDirs, runPrefix, tempDir } from "./temp";
import { leftovers } from "./temp-setup";

describe("test temporary folders", () => {
  it("creates folders under the temp directory with the run's prefix", () => {
    const dir = tempDir("probe");
    expect(dirname(dir)).toBe(tmpdir());
    expect(basename(dir).startsWith(`${runPrefix()}probe-`)).toBe(true);
    expect(existsSync(dir)).toBe(true);
  });

  it("removes every registered folder, with its contents", () => {
    const made = tempDir("probe");
    mkdirSync(join(made, "nested/deep"), { recursive: true });
    writeFileSync(join(made, "nested/deep/file.txt"), "x");
    const foreign = removeLater(join(tempDir("probe"), "from-code-under-test"));
    mkdirSync(foreign);
    removeTempDirs();
    expect(existsSync(made)).toBe(false);
    expect(existsSync(foreign)).toBe(false);
  });

  it("leaves no folder of this run behind once removed", () => {
    tempDir("probe");
    tempDir("probe");
    expect(leftovers(tmpdir(), runPrefix()).length).toBeGreaterThan(0);
    removeTempDirs();
    expect(leftovers(tmpdir(), runPrefix()).filter((name) => name.includes("-probe-"))).toEqual([]);
  });

  it("names a different prefix for each run", () => {
    expect(runPrefix("t1")).toBe("boros-t1-");
    expect(runPrefix("t1")).not.toBe(runPrefix("t2"));
  });
});

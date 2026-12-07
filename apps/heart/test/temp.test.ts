import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeLater, removeTempDirs, runPrefix, tempDir } from "./temp";
import { isolateTemp, leftovers } from "./temp-setup";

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

describe("a run's own temporary folder", () => {
  it("is where every test of the run makes its temporary folders", () => {
    expect(basename(tmpdir()).startsWith("boros-run-")).toBe(true);
  });

  it("takes the shared folder's place until teardown, which removes it", () => {
    const shared = tempDir("shared");
    const env = { TMPDIR: shared };
    const teardown = isolateTemp(shared, env);
    const own = env.TMPDIR;
    expect(dirname(own)).toBe(shared);
    mkdtempSync(join(own, "other-"));
    teardown();
    expect(env.TMPDIR).toBe(shared);
    expect(existsSync(own)).toBe(false);
  });

  it("fails the teardown when a boros-e2e folder is left, and still removes it", () => {
    const shared = tempDir("shared");
    const env = { TMPDIR: shared };
    const teardown = isolateTemp(shared, env);
    mkdtempSync(join(env.TMPDIR, "boros-e2e-"));
    expect(teardown).toThrow(/left 1 temporary folder\(s\) behind \(boros-e2e-/);
    expect(leftovers(shared, "")).toEqual([]);
  });
});

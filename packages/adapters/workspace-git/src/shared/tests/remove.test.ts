import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeFolder } from "../remove.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remove-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** How many times the folder is made and removed: the first removal stops at a moment the system chooses. */
const ROUNDS = 10;
/** How many folders sit beside the one that nobody may write in, each with a file in it. */
const BESIDE = 20;

describe("a folder that holds a folder nobody may write in, beside others", () => {
  it("is removed whole: what the first removal still takes away after it failed is no failure of the second", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const folder = join(root, `round-${round}`);
      const closed = join(folder, "notes", "closed");
      mkdirSync(closed, { recursive: true });
      writeFileSync(join(closed, "kept.txt"), "read only\n");
      for (let other = 0; other < BESIDE; other++) {
        mkdirSync(join(folder, "node_modules", `package-${other}`), { recursive: true });
        writeFileSync(join(folder, "node_modules", `package-${other}`, "index.js"), "installed\n");
      }
      chmodSync(closed, 0o555);
      try {
        await removeFolder(folder);
      } finally {
        // So that what a failure left can be cleaned up after the test.
        if (existsSync(closed)) chmodSync(closed, 0o755);
      }
      expect(existsSync(folder), `round ${round}`).toBe(false);
    }
  });
});

describe("a path that cannot be made writable", () => {
  it("fails the order with what the system said when it was made writable, and is kept", async () => {
    // A file where a folder is looked for, in a folder from which nothing may be removed.
    const closed = join(root, "closed");
    mkdirSync(closed);
    const file = join(closed, "not-a-folder");
    writeFileSync(file, "kept\n");
    chmodSync(closed, 0o555);
    try {
      await expect(removeFolder(file)).rejects.toThrow(
        new RegExp(`The system said: Error: ENOTDIR: not a directory, scandir '${file}'$`),
      );
    } finally {
      chmodSync(closed, 0o755);
    }
    expect(existsSync(file)).toBe(true);
  });
});

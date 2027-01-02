import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireInstanceLock } from "../../installation/instance-lock.ts";
import { vitalSignsIn } from "../vital-signs.ts";

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-vital-signs-at-work-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("whether a boros is at work, by the processes of the machine", () => {
  it("is so while one holds the data folder, however often it is asked, and no longer once it gave it back", async () => {
    const signs = vitalSignsIn(dataDir);
    const lock = await acquireInstanceLock(dataDir);
    expect([await signs.isBorosAtWork(), await signs.isBorosAtWork()]).toEqual([true, true]);

    lock.release();
    expect(await signs.isBorosAtWork()).toBe(false);
  });
});

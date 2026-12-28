import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeDisk } from "@boros/application/testing";
import { afterAll, describe, expect, it } from "vitest";
import { VolumeDisk } from "../disk.ts";

const root = mkdtempSync(join(tmpdir(), "boros-disk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describeDisk("the disk of a data folder that is there", () => {
  const dataDir = mkdtempSync(join(root, "there-"));
  writeFileSync(join(dataDir, "boros.db"), "");
  return { disk: new VolumeDisk(dataDir), holds: () => readdirSync(dataDir) };
});

describeDisk("the disk of a data folder that is not there yet", () => {
  const above = mkdtempSync(join(root, "above-"));
  const dataDir = join(above, "not", "yet");
  return {
    disk: new VolumeDisk(dataDir),
    holds: () => ({ above: readdirSync(above), made: existsSync(dataDir) }),
  };
});

/** Other programs write on the disk of the machine between two readings: this much is no difference. */
const SLACK_BYTES = 1_000_000_000;

describe("the disk of a data folder that is there", () => {
  it("answers the blocks that a user who is not the administrator may write, in bytes", async () => {
    const dataDir = mkdtempSync(join(root, "blocks-"));
    const free = await new VolumeDisk(dataDir).freeBytes();
    const { bavail, bsize } = statfsSync(dataDir);

    expect(Math.abs(free - bavail * bsize)).toBeLessThan(SLACK_BYTES);
  });
});

/** A folder on a volume of the system that has no block free, and is not the volume of the temporary files. */
const NO_ROOM_FOLDER = process.platform === "linux" ? "/proc" : "/dev";

describe("the disk of a data folder that is a link to another volume", () => {
  it("is read on the volume that the link leads to, not on the one of the folder above it", async () => {
    const above = mkdtempSync(join(root, "linked-"));
    const dataDir = join(above, "data");
    symlinkSync(NO_ROOM_FOLDER, dataDir);
    // The folder above has room, so a reading made there would not be the one of the data folder.
    const { bavail, bsize } = statfsSync(above);
    expect(bavail * bsize).toBeGreaterThan(0);
    expect(statfsSync(NO_ROOM_FOLDER).bavail).toBe(0);

    expect(await new VolumeDisk(dataDir).freeBytes()).toBe(0);
  });
});

describe("the disk of a data folder that is not there yet", () => {
  it("is read from the nearest folder above it, which is left as it was", async () => {
    const above = mkdtempSync(join(root, "missing-"));
    const dataDir = join(above, "not", "yet");
    const free = await new VolumeDisk(dataDir).freeBytes();

    // Without the folder above, the system would refuse a folder that is not there.
    expect(Number.isSafeInteger(free)).toBe(true);
    expect(existsSync(join(above, "not"))).toBe(false);
  });
});

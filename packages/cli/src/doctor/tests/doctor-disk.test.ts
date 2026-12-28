import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Installed } from "@boros/application";
import { TEST_POLICY } from "@boros/application/testing";
import { PolicySchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { DiskCheckup } from "../doctor-disk.ts";

const root = mkdtempSync(join(tmpdir(), "boros-doctor-disk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const GB = 1_000_000_000;

/** An installation whose policy keeps this many gigabytes free. */
function floorOf(floorGigabytes: number): Installed {
  return { projects: [], policy: PolicySchema.parse({ ...TEST_POLICY, disk: { floorGigabytes } }) };
}

/** A data folder that is there, and a reading of its disk that the test sets and that tells the folder it was asked of. */
function filled(freeBytes: number) {
  const dataDir = mkdtempSync(join(root, "data-"));
  const asked: string[] = [];
  const part = new DiskCheckup(dataDir, async (folder) => {
    asked.push(folder);
    return freeBytes;
  });
  return { dataDir, asked, part };
}

const ADVICE_OFF = "lower `disk.floorGigabytes` in the policy file, where 0 turns the floor off.";

describe("a look at the disk of the data folder", () => {
  it("names itself", () => {
    expect(new DiskCheckup(root).about).toBe("disk");
  });

  it("is wrong under the floor, says that no new work starts, and says how to make room", async () => {
    const { dataDir, asked, part } = filled(5 * GB - 1);
    expect(await part.examine(floorOf(5))).toEqual([
      {
        name: "disk",
        where: dataDir,
        status: "wrong",
        seen: "The disk of the data folder has 4 GB free, under the floor of 5 GB of the policy: boros starts no run, gate or review until there is room.",
        advice: `Free space on the volume that holds that folder, or ${ADVICE_OFF}`,
      },
    ]);
    expect(asked).toEqual([dataDir]);
  });

  it("is ok at the floor and above it, and gives both in gigabytes", async () => {
    const at = filled(5 * GB);
    expect(await at.part.examine(floorOf(5))).toEqual([
      {
        name: "disk",
        where: at.dataDir,
        status: "ok",
        seen: "The disk of the data folder has 5 GB free, at or above the floor of 5 GB of the policy.",
      },
    ]);
    const above = filled(120 * GB + 7);
    expect(await above.part.examine(floorOf(5))).toEqual([
      {
        name: "disk",
        where: above.dataDir,
        status: "ok",
        seen: "The disk of the data folder has 120 GB free, at or above the floor of 5 GB of the policy.",
      },
    ]);
  });

  it("is absent with a floor of 0, and reads nothing", async () => {
    const { asked, part } = filled(0);
    expect(await part.examine(floorOf(0))).toEqual([
      {
        name: "disk",
        status: "absent",
        seen: "The floor of free space of the policy is 0: boros watches no free space on the disk.",
      },
    ]);
    expect(asked).toEqual([]);
  });

  it("is wrong when the reading fails, with what the system said", async () => {
    const dataDir = mkdtempSync(join(root, "unread-"));
    const part = new DiskCheckup(dataDir, async () => {
      throw new Error("EIO: i/o error, statfs");
    });
    expect(await part.examine(floorOf(5))).toEqual([
      {
        name: "disk",
        where: dataDir,
        status: "wrong",
        seen: "The free space of the disk of the data folder could not be read.",
        said: "EIO: i/o error, statfs",
        advice: `Look at what the system said of that folder, or ${ADVICE_OFF}`,
      },
    ]);
  });

  it("reads a data folder that is not there yet at the nearest folder above it, and makes none", async () => {
    const above = mkdtempSync(join(root, "above-"));
    const dataDir = join(above, "not", "yet");
    const asked: string[] = [];
    const part = new DiskCheckup(dataDir, async (folder) => {
      asked.push(folder);
      return GB;
    });
    expect(await part.examine(floorOf(5))).toMatchObject([{ status: "wrong", where: above }]);
    expect(asked).toEqual([above]);
    expect(existsSync(join(above, "not"))).toBe(false);
  });

  it("reads the real disk of the volume when it is given no reading of its own", async () => {
    const dataDir = join(root, "real");
    mkdirSync(dataDir);
    const [found, ...more] = await new DiskCheckup(dataDir).examine(floorOf(1));
    expect(more).toEqual([]);
    expect(found?.where).toBe(dataDir);
    // ok or wrong, as full as the disk of the machine is: either way, it was read.
    expect(found?.seen).toMatch(/^The disk of the data folder has \d+ GB free/);
  });

  it("looks at nothing when the policy could not be read, which is told where it was read", async () => {
    const { asked, part } = filled(0);
    expect(await part.examine({ projects: [] })).toEqual([]);
    expect(asked).toEqual([]);
  });
});

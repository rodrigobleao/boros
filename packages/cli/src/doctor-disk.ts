import { existsSync } from "node:fs";
import { type Examinable, type Finding, type Installed, saidBy } from "@boros/application";
import { BYTES_PER_GIGABYTE, isDiskShort } from "@boros/kernel";
import { VolumeDisk } from "./disk.ts";
import { nearestAbove } from "./folders.ts";

/** How many bytes are free on the volume that holds a folder that is there. A test says its own. */
export type FreeBytesIn = (folder: string) => Promise<number>;

const onTheVolume: FreeBytesIn = (folder) => new VolumeDisk(folder).freeBytes();

/** Whole gigabytes, rounded down, as the troubles of a working boros tell them. */
function gigabytesIn(bytes: number): number {
  return Math.floor(bytes / BYTES_PER_GIGABYTE);
}

const TURN_OFF = "lower `disk.floorGigabytes` in the policy file, where 0 turns the floor off";

/**
 * The free space of the volume that holds the data folder, against the floor of the policy: under
 * it, a working boros starts no new work. A data folder that is not there yet is read at the
 * nearest folder above it, where it would be made, and is not made.
 */
export class DiskCheckup implements Examinable {
  readonly about = "disk";
  private readonly dataDir: string;
  private readonly freeBytesIn: FreeBytesIn;

  constructor(dataDir: string, freeBytesIn: FreeBytesIn = onTheVolume) {
    this.dataDir = dataDir;
    this.freeBytesIn = freeBytesIn;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    // A policy that could not be read names no floor to look at, and is told as wrong where it was read.
    if (installed.policy === undefined) return [];
    const policy = installed.policy;
    const floor = policy.disk.floorGigabytes;
    if (!isDiskShort(0, policy)) {
      const seen = "The floor of free space of the policy is 0: boros watches no free space on the disk.";
      return [{ name: this.about, status: "absent", seen }];
    }
    const where = existsSync(this.dataDir) ? this.dataDir : nearestAbove(this.dataDir);
    const about = { name: this.about, where };
    let freeBytes: number;
    try {
      freeBytes = await this.freeBytesIn(where);
    } catch (failure) {
      return [
        {
          ...about,
          status: "wrong",
          seen: "The free space of the disk of the data folder could not be read.",
          said: saidBy(failure),
          advice: `Look at what the system said of that folder, or ${TURN_OFF}.`,
        },
      ];
    }
    const free = `The disk of the data folder has ${gigabytesIn(freeBytes)} GB free`;
    if (isDiskShort(freeBytes, policy)) {
      return [
        {
          ...about,
          status: "wrong",
          seen: `${free}, under the floor of ${floor} GB of the policy: boros starts no run, gate or review until there is room.`,
          advice: `Free space on the volume that holds that folder, or ${TURN_OFF}.`,
        },
      ];
    }
    return [{ ...about, status: "ok", seen: `${free}, at or above the floor of ${floor} GB of the policy.` }];
  }
}

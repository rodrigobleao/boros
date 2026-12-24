import { existsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import type { Disk } from "@boros/application";
import { nearestAbove } from "./folders.ts";

/**
 * The free space of the volume that holds the data folder, as the system tells it: the one place of
 * boros that reads it. A data folder that is not there yet is on the volume of the nearest folder
 * above it, where it would be made.
 */
export class VolumeDisk implements Disk {
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  async freeBytes(): Promise<number> {
    // The data folder itself, and not the folder above it: it may be a mount point, or a link to another volume.
    const folder = existsSync(this.dataDir) ? this.dataDir : nearestAbove(this.dataDir);
    // The blocks that a user who is not the administrator may still write: what boros may use.
    const { bavail, bsize } = await statfs(folder);
    return bavail * bsize;
  }
}

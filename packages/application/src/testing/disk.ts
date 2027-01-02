import { BYTES_PER_GIGABYTE, MAX_DISK_FLOOR_GIGABYTES } from "@boros/kernel";
import type { Disk } from "../installation/disk.ts";

/** More room than any floor that the policy allows, so a test that does not care never waits for the disk. */
export const ROOMY_BYTES = (MAX_DISK_FLOOR_GIGABYTES + 1) * BYTES_PER_GIGABYTE;

/** A disk that a test fills and empties by setting its free bytes, and whose reading it can make fail. */
export class FakeDisk implements Disk {
  /** How many bytes are free now. */
  free: number;
  /** While set, every reading fails with these words. */
  failing: string | undefined;
  /** How many times the disk was read. */
  reads = 0;

  constructor(free: number = ROOMY_BYTES) {
    this.free = free;
  }

  async freeBytes(): Promise<number> {
    this.reads += 1;
    if (this.failing !== undefined) throw new Error(this.failing);
    return this.free;
  }
}

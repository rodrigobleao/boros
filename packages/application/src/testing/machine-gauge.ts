import { BYTES_PER_MEGABYTE, MAX_FREE_MEMORY_FLOOR_MEGABYTES } from "@boros/kernel";
import type { LoadAndFreeMemory, MachineGauge } from "../ports.ts";

const LOAD_OF_AN_IDLE_MACHINE = 0;
export const AMPLE_FREE_MEMORY_BYTES = (MAX_FREE_MEMORY_FLOOR_MEGABYTES + 1) * BYTES_PER_MEGABYTE;

export class FakeMachineGauge implements MachineGauge {
  load: number;
  freeMemoryBytes: number;
  failing: string | undefined;
  reads = 0;

  constructor(load: number = LOAD_OF_AN_IDLE_MACHINE, freeMemoryBytes: number = AMPLE_FREE_MEMORY_BYTES) {
    this.load = load;
    this.freeMemoryBytes = freeMemoryBytes;
  }

  async readLoadAndFreeMemory(): Promise<LoadAndFreeMemory> {
    this.reads += 1;
    if (this.failing !== undefined) throw new Error(this.failing);
    return { oneMinuteLoadAverage: this.load, bytesFreeForNewWork: this.freeMemoryBytes };
  }
}

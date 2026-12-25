import { execFile } from "node:child_process";
import { freemem, loadavg } from "node:os";
import { promisify } from "node:util";
import type { LoadAndFreeMemory, MachineGauge } from "@boros/application";

const VM_STAT = "/usr/bin/vm_stat";
const VM_STAT_TIMEOUT_MS = 10_000;
const PLATFORM_OF_MACOS = "darwin";

const PAGE_SIZE_IN_BYTES = /\(page size of (\d+) bytes\)/;
const PAGES_FREE = /^Pages free: +(\d+)\.$/m;
const PAGES_INACTIVE = /^Pages inactive: +(\d+)\.$/m;
const PAGES_SPECULATIVE = /^Pages speculative: +(\d+)\.$/m;
const PAGES_PURGEABLE = /^Pages purgeable: +(\d+)\.$/m;

export type SystemCounters = {
  readonly platform: string;
  loadAverages(): readonly number[];
  availableMemoryBytes(): number;
  printVmStat(): Promise<string>;
};

export function countersOfThisSystem(
  vmStatProgram: string = VM_STAT,
  timeoutMs: number = VM_STAT_TIMEOUT_MS,
): SystemCounters {
  return {
    platform: process.platform,
    loadAverages: loadavg,
    availableMemoryBytes: freemem,
    printVmStat: async () => (await promisify(execFile)(vmStatProgram, [], { timeout: timeoutMs })).stdout,
  };
}

function findNumberInVmStat(printed: string, pattern: RegExp): number {
  const digits = pattern.exec(printed)?.[1];
  if (digits === undefined) throw new Error(`${VM_STAT} printed nothing that matches ${pattern}.`);
  return Number(digits);
}

function sumReusableMemoryInVmStat(printed: string): number {
  const reusablePages =
    findNumberInVmStat(printed, PAGES_FREE) +
    findNumberInVmStat(printed, PAGES_INACTIVE) +
    findNumberInVmStat(printed, PAGES_SPECULATIVE) +
    findNumberInVmStat(printed, PAGES_PURGEABLE);
  return reusablePages * findNumberInVmStat(printed, PAGE_SIZE_IN_BYTES);
}

export class SystemMachineGauge implements MachineGauge {
  private readonly counters: SystemCounters;

  constructor(counters: SystemCounters = countersOfThisSystem()) {
    this.counters = counters;
  }

  async readLoadAndFreeMemory(): Promise<LoadAndFreeMemory> {
    const [oneMinuteLoadAverage] = this.counters.loadAverages();
    if (oneMinuteLoadAverage === undefined) throw new Error("The system gave no load average.");
    return { oneMinuteLoadAverage, bytesFreeForNewWork: await this.readBytesFreeForNewWork() };
  }

  private async readBytesFreeForNewWork(): Promise<number> {
    if (this.counters.platform === PLATFORM_OF_MACOS) {
      return sumReusableMemoryInVmStat(await this.counters.printVmStat());
    }
    const availableBytes = this.counters.availableMemoryBytes();
    // why: Node answers zero when the system does not say how much memory is available; held by "fails on Linux when the memory is told as zero, which is how Node says that it could not be read"
    if (availableBytes === 0) throw new Error("The system did not say how much memory is available.");
    return availableBytes;
  }
}

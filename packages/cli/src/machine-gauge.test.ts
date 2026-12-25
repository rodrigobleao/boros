import { loadavg, totalmem } from "node:os";
import { describeMachineGauge } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { countersOfThisSystem, type SystemCounters, SystemMachineGauge } from "./machine-gauge.ts";

const PRINTED_BY_VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    1000.
Pages active:                                106211.
Pages inactive:                                 200.
Pages speculative:                               30.
Pages throttled:                                  7.
Pages wired down:                             79024.
Pages purgeable:                                  4.
"Translation faults":                     533284480.
Pages purged:                                579990.
File-backed pages:                           154171.
`;

const linuxWith = (counters: Partial<SystemCounters> = {}): SystemCounters => ({
  platform: "linux",
  loadAverages: () => [1.5, 2.5, 3.5],
  availableMemoryBytes: () => 4_096,
  printVmStat: () => Promise.reject(new Error("Linux has no vm_stat.")),
  ...counters,
});

const macosThatPrints = (printed: string): SystemCounters =>
  linuxWith({ platform: "darwin", printVmStat: async () => printed });

const gaugeUnderTest = (counters: SystemCounters, silent: SystemCounters) => ({
  gauge: new SystemMachineGauge(counters),
  gaugeOfSilentSystem: new SystemMachineGauge(silent),
  snapshotWhatReadingMustNotChange: () => ({ folder: process.cwd(), environment: { ...process.env } }),
});

describeMachineGauge("the gauge of the system where the test runs", () =>
  gaugeUnderTest(countersOfThisSystem(), { ...countersOfThisSystem(), loadAverages: () => [] }),
);

describeMachineGauge("the gauge of a Linux", () =>
  gaugeUnderTest(linuxWith(), linuxWith({ availableMemoryBytes: () => 0 })),
);

describeMachineGauge("the gauge of a macOS", () =>
  gaugeUnderTest(macosThatPrints(PRINTED_BY_VM_STAT), macosThatPrints("")),
);

describe("the gauge of a Linux", () => {
  it("answers the load of the first minute, and the memory that Node says is available", async () => {
    expect(await new SystemMachineGauge(linuxWith()).readLoadAndFreeMemory()).toEqual({
      oneMinuteLoadAverage: 1.5,
      bytesFreeForNewWork: 4_096,
    });
  });

  it("fails on Linux when the memory is told as zero, which is how Node says that it could not be read", async () => {
    const gauge = new SystemMachineGauge(linuxWith({ availableMemoryBytes: () => 0 }));
    await expect(gauge.readLoadAndFreeMemory()).rejects.toThrow(
      /^The system did not say how much memory is available\.$/,
    );
  });

  it("fails when the system gives no load average", async () => {
    const gauge = new SystemMachineGauge(linuxWith({ loadAverages: () => [] }));
    await expect(gauge.readLoadAndFreeMemory()).rejects.toThrow(/^The system gave no load average\.$/);
  });
});

describe("the gauge of a macOS", () => {
  it("answers the pages that are free, inactive, speculative and purgeable, at the page size that is printed", async () => {
    const reading = await new SystemMachineGauge(macosThatPrints(PRINTED_BY_VM_STAT)).readLoadAndFreeMemory();
    expect(reading).toEqual({ oneMinuteLoadAverage: 1.5, bytesFreeForNewWork: 20_217_856 });

    const smallPages = PRINTED_BY_VM_STAT.replace("16384", "4096");
    const readingOfSmallPages = await new SystemMachineGauge(
      macosThatPrints(smallPages),
    ).readLoadAndFreeMemory();
    expect(readingOfSmallPages.bytesFreeForNewWork).toBe(5_054_464);
  });

  it.each([
    ["(page size of 16384 bytes)", "/\\(page size of (\\d+) bytes\\)/"],
    ["Pages free:", "/^Pages free: +(\\d+)\\.$/m"],
    ["Pages inactive:", "/^Pages inactive: +(\\d+)\\.$/m"],
    ["Pages speculative:", "/^Pages speculative: +(\\d+)\\.$/m"],
    ["Pages purgeable:", "/^Pages purgeable: +(\\d+)\\.$/m"],
  ])("fails, and never counts zero, when vm_stat does not print %s", async (missing, pattern) => {
    const gauge = new SystemMachineGauge(macosThatPrints(PRINTED_BY_VM_STAT.replace(missing, "")));
    await expect(gauge.readLoadAndFreeMemory()).rejects.toThrow(
      new Error(`/usr/bin/vm_stat printed nothing that matches ${pattern}.`),
    );
  });

  it.each([
    ["a word before the name", "Pages free:", "Other Pages free:"],
    ["a number that goes on after its point", "1000.", "1000.5"],
  ])("takes no line with %s for a count", async (_what, line, changed) => {
    const gauge = new SystemMachineGauge(macosThatPrints(PRINTED_BY_VM_STAT.replace(line, changed)));
    await expect(gauge.readLoadAndFreeMemory()).rejects.toThrow("Pages free");
  });
});

describe("the counters of the system where the test runs", () => {
  it("are those that Node reads", () => {
    const counters = countersOfThisSystem();
    expect(counters.platform).toBe(process.platform);
    const loadsBefore = loadavg();
    expect([loadsBefore, loadavg()]).toContainEqual(counters.loadAverages());
    expect(counters.availableMemoryBytes()).toBeGreaterThan(0);
    expect(counters.availableMemoryBytes()).toBeLessThan(totalmem());
  });

  it("hold what the program printed, whole", async () => {
    expect(await countersOfThisSystem("/bin/pwd").printVmStat()).toBe(`${process.cwd()}\n`);
  });

  it("fail when the program is not there, and when it never ends", async () => {
    await expect(countersOfThisSystem("/no/such/program").printVmStat()).rejects.toThrow("ENOENT");
    await expect(countersOfThisSystem("/bin/cat", 50).printVmStat()).rejects.toThrow("/bin/cat");
  });
});

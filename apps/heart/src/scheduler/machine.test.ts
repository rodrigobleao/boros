import { describe, expect, it } from "vitest";
import { fromMeminfo, fromMemorystatus, memoryInUse } from "./machine";

describe("memory in use", () => {
  it("reads macOS's available percentage", () => {
    expect(fromMemorystatus("35\n")).toBeCloseTo(0.65);
    expect(fromMemorystatus("nope")).toBeNull();
  });

  it("counts Linux's reclaimable cache as available", () => {
    const meminfo = "MemTotal:       8000000 kB\nMemFree:         100000 kB\nMemAvailable:   6000000 kB\n";
    expect(fromMeminfo(meminfo)).toBeCloseTo(0.25);
    expect(fromMeminfo("MemTotal: 1 kB\n")).toBeNull();
  });

  it("gives a share between 0 and 1 on this machine", () => {
    const m = memoryInUse();
    expect(m).toBeGreaterThanOrEqual(0);
    expect(m).toBeLessThanOrEqual(1);
  });
});

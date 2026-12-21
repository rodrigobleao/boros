import { describe, expect, it } from "vitest";
import { schedulerSection } from "./scheduler";

/** A scheduler section from before boros#1426 and boros#1424: every required field, no sharedDocsConcurrency or idleAlertMinutes. */
const older = {
  maxAgents: 6,
  cpuLimit: 0.85,
  memoryLimit: 0.85,
  maxMergeQueue: 3,
  minFreeDiskGb: 5,
  updateDrainMinutes: 10,
  updateBatchMinutes: 45,
  sharedFileConcurrency: 2,
  maxConflictShare: 0.3,
  mergeablePaths: [],
  exclusivePaths: [],
};

describe("scheduler.sharedDocsConcurrency (boros#1426)", () => {
  it("defaults to four cards, also for a settings file from before it", () => {
    expect(schedulerSection.parse(older).sharedDocsConcurrency).toBe(4);
  });

  it("accepts a whole number from 1 to 32 and rejects anything else", () => {
    expect(schedulerSection.parse({ ...older, sharedDocsConcurrency: 6 }).sharedDocsConcurrency).toBe(6);
    for (const bad of [0, 33, 1.5, "4"])
      expect(schedulerSection.safeParse({ ...older, sharedDocsConcurrency: bad }).success).toBe(false);
  });
});

describe("scheduler.idleAlertMinutes (boros#1424)", () => {
  it("defaults to 15 minutes, also for a settings file from before it", () => {
    expect(schedulerSection.parse(older).idleAlertMinutes).toBe(15);
  });

  it("accepts a positive whole number of minutes and rejects anything else", () => {
    expect(schedulerSection.parse({ ...older, idleAlertMinutes: 30 }).idleAlertMinutes).toBe(30);
    for (const bad of [0, -5, 2.5, "15"])
      expect(schedulerSection.safeParse({ ...older, idleAlertMinutes: bad }).success).toBe(false);
  });
});

describe("scheduler.batteryMinPercent (boros#1555)", () => {
  it("defaults to 20 percent, also for a settings file from before it", () => {
    expect(schedulerSection.parse(older).batteryMinPercent).toBe(20);
  });

  it("accepts a whole percentage from 0 to 100 and rejects anything else", () => {
    expect(schedulerSection.parse({ ...older, batteryMinPercent: 0 }).batteryMinPercent).toBe(0);
    expect(schedulerSection.parse({ ...older, batteryMinPercent: 35 }).batteryMinPercent).toBe(35);
    for (const bad of [-1, 101, 12.5, "20"])
      expect(schedulerSection.safeParse({ ...older, batteryMinPercent: bad }).success).toBe(false);
  });
});

describe("scheduler.updateHeadTurnMinutes (boros#1717)", () => {
  it("defaults to 5 minutes, also for a settings file from before it", () => {
    expect(schedulerSection.parse(older).updateHeadTurnMinutes).toBe(5);
  });

  it("accepts 0 to 30 minutes and rejects anything else", () => {
    expect(schedulerSection.parse({ ...older, updateHeadTurnMinutes: 0 }).updateHeadTurnMinutes).toBe(0);
    expect(schedulerSection.parse({ ...older, updateHeadTurnMinutes: 30 }).updateHeadTurnMinutes).toBe(30);
    for (const bad of [-1, 31, "5"])
      expect(schedulerSection.safeParse({ ...older, updateHeadTurnMinutes: bad }).success).toBe(false);
  });
});

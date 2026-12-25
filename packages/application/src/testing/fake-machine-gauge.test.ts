import { compareMachineWithLimits, MAX_FREE_MEMORY_FLOOR_MEGABYTES, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { testApplication } from "./fakes.ts";
import { FakeMachineGauge } from "./machine-gauge.ts";
import { describeMachineGauge } from "./machine-gauge-contract.ts";
import { TEST_POLICY } from "./projects.ts";

describeMachineGauge("the fake gauge", () => {
  const gauge = new FakeMachineGauge();
  const gaugeOfSilentSystem = new FakeMachineGauge();
  gaugeOfSilentSystem.failing = "The system said nothing.";
  return {
    gauge,
    gaugeOfSilentSystem,
    snapshotWhatReadingMustNotChange: () => ({
      load: gauge.load,
      freeMemoryBytes: gauge.freeMemoryBytes,
      failing: gauge.failing,
    }),
  };
});

describe("the fake gauge", () => {
  it("answers the load and the memory that the test set, fails while the test says so, and counts its reads", async () => {
    const gauge = new FakeMachineGauge(3, 7_000);
    expect(await gauge.readLoadAndFreeMemory()).toEqual({
      oneMinuteLoadAverage: 3,
      bytesFreeForNewWork: 7_000,
    });

    gauge.load = 9.5;
    gauge.freeMemoryBytes = 20;
    expect(await gauge.readLoadAndFreeMemory()).toEqual({
      oneMinuteLoadAverage: 9.5,
      bytesFreeForNewWork: 20,
    });

    gauge.failing = "The system said nothing.";
    await expect(gauge.readLoadAndFreeMemory()).rejects.toThrow("The system said nothing.");
    expect(gauge.reads).toBe(3);
  });

  it("is under the strictest limits that the policy allows, in an application whose test set none", async () => {
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      places: { loadLimit: Number.MIN_VALUE, freeMemoryFloorMegabytes: MAX_FREE_MEMORY_FLOOR_MEGABYTES },
    });
    const reading = await testApplication({ policy }).machineGauge.readLoadAndFreeMemory();
    const measures = {
      load: reading.oneMinuteLoadAverage,
      freeMemoryMegabytes: reading.bytesFreeForNewWork / 1_000_000,
    };

    expect(compareMachineWithLimits(measures, policy).kind).toBe("under");
  });

  it("is the one that the test handed to the application", () => {
    const machineGauge = new FakeMachineGauge(3);
    expect(testApplication({ machineGauge }).machineGauge).toBe(machineGauge);
  });
});

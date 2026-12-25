import { describe, expect, it } from "vitest";
import type { Awaitable, LoadAndFreeMemory, MachineGauge } from "../ports.ts";

export type MachineGaugeUnderTest = {
  readonly gauge: MachineGauge;
  readonly gaugeOfSilentSystem: MachineGauge;
  snapshotWhatReadingMustNotChange(): Awaitable<unknown>;
};

function expectFiniteAndNotNegative(reading: LoadAndFreeMemory): void {
  expect(Object.keys(reading).sort()).toEqual(["bytesFreeForNewWork", "oneMinuteLoadAverage"]);
  for (const measure of [reading.oneMinuteLoadAverage, reading.bytesFreeForNewWork]) {
    expect(Number.isFinite(measure)).toBe(true);
    expect(measure).toBeGreaterThanOrEqual(0);
  }
}

export function describeMachineGauge(
  name: string,
  make: () => MachineGaugeUnderTest | Promise<MachineGaugeUnderTest>,
): void {
  describe(`${name}, as a gauge of the machine`, () => {
    it("answers a load and a free memory that are finite and never negative", async () => {
      const { gauge } = await make();

      expectFiniteAndNotNegative(await gauge.readLoadAndFreeMemory());
    });

    it("changes nothing when it is read, and answers in the same way when it is read again", async () => {
      const { gauge, snapshotWhatReadingMustNotChange } = await make();
      const before = await snapshotWhatReadingMustNotChange();
      const readings = [await gauge.readLoadAndFreeMemory(), await gauge.readLoadAndFreeMemory()];

      expect(await snapshotWhatReadingMustNotChange()).toEqual(before);
      for (const reading of readings) expectFiniteAndNotNegative(reading);
    });

    it("fails when the system cannot answer, and fails again when it is read again", async () => {
      const { gaugeOfSilentSystem } = await make();

      await expect(gaugeOfSilentSystem.readLoadAndFreeMemory()).rejects.toThrow();
      await expect(gaugeOfSilentSystem.readLoadAndFreeMemory()).rejects.toThrow();
    });
  });
}

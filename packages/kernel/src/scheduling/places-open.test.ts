import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { compareMachineWithLimits, type MachineReading, placesOpenFor } from "./places-open.ts";

const policyWith = (places: object) =>
  PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 5, places });

const BOTH_LIMITS = policyWith({ lowest: 2, loadLimit: 8, freeMemoryFloorMegabytes: 2_000 });
const LOAD_ALONE = policyWith({ lowest: 2, loadLimit: 8 });
const MEMORY_ALONE = policyWith({ lowest: 2, freeMemoryFloorMegabytes: 2_000 });
const NO_LIMIT = policyWith({ lowest: 2 });

const UNWATCHED: MachineReading = { kind: "unwatched" };
const UNDER: MachineReading = { kind: "under", load: 8, freeMemoryMegabytes: 2_000 };
const OVER: MachineReading = { kind: "over", passed: "load", found: 9, limit: 8 };
const UNREAD: MachineReading = { kind: "unread", why: "the system gave no load" };

describe("the measures of a machine beside the limits of the policy", () => {
  it("are under them exactly at both limits, and say what was read", () => {
    const atBoth = { load: 8, freeMemoryMegabytes: 2_000 };
    expect(compareMachineWithLimits(atBoth, BOTH_LIMITS)).toEqual({ kind: "under", ...atBoth });
  });

  it("are over the limit of load one above it, with the load and the limit", () => {
    const loaded = { load: 9, freeMemoryMegabytes: 2_000 };
    const over = { kind: "over", passed: "load", found: 9, limit: 8 };
    expect(compareMachineWithLimits(loaded, BOTH_LIMITS)).toEqual(over);
    expect(compareMachineWithLimits(loaded, LOAD_ALONE)).toEqual(over);
  });

  it("are over the floor of memory one megabyte below it, with the free memory and the floor", () => {
    const short = { load: 8, freeMemoryMegabytes: 1_999 };
    const over = { kind: "over", passed: "free-memory", found: 1_999, limit: 2_000 };
    expect(compareMachineWithLimits(short, BOTH_LIMITS)).toEqual(over);
    expect(compareMachineWithLimits(short, MEMORY_ALONE)).toEqual(over);
  });

  it("name the load when both limits are passed", () => {
    const choked = { load: 9, freeMemoryMegabytes: 1_999 };
    expect(compareMachineWithLimits(choked, BOTH_LIMITS)).toMatchObject({ passed: "load" });
  });

  it("are never over a limit that is off, and are not watched when both are", () => {
    const choked = { load: 5_000, freeMemoryMegabytes: 0 };
    const noMemory = { load: 8, freeMemoryMegabytes: 0 };
    const loaded = { load: 5_000, freeMemoryMegabytes: 2_000 };
    expect(compareMachineWithLimits(noMemory, LOAD_ALONE)).toEqual({ kind: "under", ...noMemory });
    expect(compareMachineWithLimits(loaded, MEMORY_ALONE)).toEqual({ kind: "under", ...loaded });
    expect(compareMachineWithLimits(choked, NO_LIMIT)).toEqual({ kind: "unwatched" });
  });
});

describe("the places open for a reading of the machine", () => {
  it.each([UNWATCHED, UNDER])("are the highest number when it is $kind, however few are held", (reading) => {
    expect(placesOpenFor(reading, BOTH_LIMITS, 0)).toEqual({ open: 5, why: reading });
    expect(placesOpenFor(reading, BOTH_LIMITS, 5)).toEqual({ open: 5, why: reading });
  });

  it.each([OVER, UNREAD])(
    "are the lowest number or the ones held when it is $kind, and never above the highest",
    (reading) => {
      const openWith = (heldNow: number) => placesOpenFor(reading, BOTH_LIMITS, heldNow);
      expect(openWith(0)).toEqual({ open: 2, why: reading });
      expect(openWith(1).open).toBe(2);
      expect(openWith(2).open).toBe(2);
      expect(openWith(3).open).toBe(3);
      expect(openWith(5).open).toBe(5);
      expect(openWith(6).open).toBe(5);
    },
  );

  it.each([UNWATCHED, UNDER, OVER, UNREAD])(
    "are the same number when it is $kind and the lowest is the highest",
    (reading) => {
      const fixed = policyWith({ lowest: 5, loadLimit: 8 });
      for (const heldNow of [0, 4, 5]) expect(placesOpenFor(reading, fixed, heldNow).open).toBe(5);
    },
  );
});

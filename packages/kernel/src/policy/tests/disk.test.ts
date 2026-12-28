import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BYTES_PER_GIGABYTE } from "../../shared/units.ts";
import { DiskSchema, isDiskShort, MAX_DISK_FLOOR_GIGABYTES } from "../disk.ts";

const floor = fc.integer({ min: 0, max: MAX_DISK_FLOOR_GIGABYTES });
const free = fc.nat({ max: (MAX_DISK_FLOOR_GIGABYTES + 1) * BYTES_PER_GIGABYTE });
const policyOf = (floorGigabytes: number) => ({ disk: DiskSchema.parse({ floorGigabytes }) });

describe("the floor of the disk", () => {
  it("is five gigabytes unless the policy says otherwise", () => {
    expect(DiskSchema.parse({})).toEqual({ floorGigabytes: 5 });
  });

  it("is a whole number of gigabytes from zero to a million", () => {
    expect(DiskSchema.parse({ floorGigabytes: 0 })).toEqual({ floorGigabytes: 0 });
    expect(DiskSchema.parse({ floorGigabytes: 1_000_000 })).toEqual({ floorGigabytes: 1_000_000 });
    expect(DiskSchema.safeParse({ floorGigabytes: -1 }).success).toBe(false);
    expect(DiskSchema.safeParse({ floorGigabytes: 1_000_001 }).success).toBe(false);
    expect(DiskSchema.safeParse({ floorGigabytes: 1.5 }).success).toBe(false);
    expect(DiskSchema.safeParse({ floorBytes: 1 }).success).toBe(false);
  });

  it("is short with less free whenever it is short, and with a higher floor", async () => {
    await fc.assert(
      fc.property(floor, free, fc.nat(), fc.nat({ max: 10 }), (gigabytes, bytes, less, higher) => {
        if (!isDiskShort(bytes, policyOf(gigabytes))) return;
        expect(isDiskShort(Math.max(0, bytes - less), policyOf(gigabytes))).toBe(true);
        const raised = Math.min(MAX_DISK_FLOOR_GIGABYTES, gigabytes + higher);
        expect(isDiskShort(bytes, policyOf(raised))).toBe(true);
      }),
    );
  });

  it("is reached by the last byte: one byte under it is short, the floor itself is not", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_DISK_FLOOR_GIGABYTES }), (gigabytes) => {
        const bytes = gigabytes * BYTES_PER_GIGABYTE;
        expect(isDiskShort(bytes - 1, policyOf(gigabytes))).toBe(true);
        expect(isDiskShort(bytes, policyOf(gigabytes))).toBe(false);
      }),
    );
  });

  it("never stops anything when it is zero, however full the disk is", async () => {
    await fc.assert(
      fc.property(free, (bytes) => {
        expect(isDiskShort(bytes, policyOf(0))).toBe(false);
      }),
    );
  });
});

import { describe, expect, it } from "vitest";
import type { Disk } from "../installation/disk.ts";
import type { Awaitable } from "../ports.ts";

export type DiskUnderTest = {
  readonly disk: Disk;
  /** What the disk under test holds, in a form that two looks can compare: a reading must not change it. */
  holds(): Awaitable<unknown>;
};

/**
 * What every disk owes the application, whatever stands behind it. An adapter calls this from its
 * own tests, with a folder of the test.
 */
export function describeDisk(name: string, make: () => DiskUnderTest | Promise<DiskUnderTest>): void {
  describe(`${name}, as a disk`, () => {
    it("answers a whole number of bytes, never a negative one", async () => {
      const { disk } = await make();
      const free = await disk.freeBytes();

      expect(Number.isSafeInteger(free)).toBe(true);
      expect(free).toBeGreaterThanOrEqual(0);
    });

    it("changes nothing when it is asked, however many times", async () => {
      const { disk, holds } = await make();
      const before = await holds();
      const answers = [await disk.freeBytes(), await disk.freeBytes()];

      expect(await holds()).toEqual(before);
      for (const free of answers) expect(Number.isSafeInteger(free) && free >= 0).toBe(true);
    });
  });
}

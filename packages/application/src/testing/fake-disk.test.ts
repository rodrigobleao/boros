import { describe, expect, it } from "vitest";
import { FakeDisk } from "./disk.ts";
import { describeDisk } from "./disk-contract.ts";

describeDisk("the fake disk", () => {
  const disk = new FakeDisk();
  return { disk, holds: () => ({ free: disk.free, failing: disk.failing }) };
});

describe("the fake disk", () => {
  it("answers what the test set, and fails while the test says so", async () => {
    const disk = new FakeDisk(7);
    expect(await disk.freeBytes()).toBe(7);
    disk.failing = "The volume is gone.";
    await expect(disk.freeBytes()).rejects.toThrow("The volume is gone.");
    expect(disk.reads).toBe(2);
  });
});

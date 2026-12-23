import { InstantSchema } from "@boros/kernel";
import type { QuotaWindow } from "@boros/runtime-claude";
import { describe, expect, it } from "vitest";
import { quotaLines } from "./quota.ts";
import type { Runtimes } from "./runtimes.ts";

/** Runtimes of which only the quota is asked: `limited` answers these windows, and `free` has nothing to read. */
function runtimesWith(windows: readonly QuotaWindow[]): Runtimes {
  const runtime = async () => {
    throw new Error("Reading the quota carries out no run.");
  };
  return {
    limited: { runtime, quota: async () => ({ read: async () => ({ windows }) }) },
    free: { runtime },
  };
}

describe("the quota of a runtime, as `boros quota` says it", () => {
  it("has a line for each window, with how much is used and when it starts again", async () => {
    const resetsAt = InstantSchema.parse(Date.parse("2026-12-21T22:00:00.000Z"));
    const windows = [
      { name: "5 hours", usedPercent: 41.6, resetsAt },
      { name: "7 days", usedPercent: undefined, resetsAt: undefined },
      { name: "30 days", usedPercent: 0, resetsAt: undefined },
    ];

    expect(await quotaLines("limited", runtimesWith(windows))).toEqual([
      "limited  5 hours  42% used, resets 2026-12-21T22:00:00.000Z",
      "limited  7 days  use not known",
      "limited  30 days  0% used",
    ]);
  });

  it("says that an account has no limits by plan when its reading has no window", async () => {
    expect(await quotaLines("limited", runtimesWith([]))).toEqual(["limited  has no limits by plan"]);
  });

  it("says that there is nothing to read for a runtime without a quota, or one that does not exist", async () => {
    const runtimes = runtimesWith([]);
    expect(await quotaLines("free", runtimes)).toEqual(["free  has no quota that boros can read"]);
    expect(await quotaLines("nobody", runtimes)).toEqual(["nobody  has no quota that boros can read"]);
  });

  it("looks among the runtimes of boros when it is given no others", async () => {
    expect(await quotaLines("scripted")).toEqual(["scripted  has no quota that boros can read"]);
  });
});
